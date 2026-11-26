// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Generic OpenID Connect providers (Google, Microsoft, any standards issuer):
// config from env, and the identity rule for an already signature-verified
// id_token — which issuer is acceptable and which claim is the stable
// subject. The network half (discovery, code exchange, JWKS) is server code.
//
// Subject = `oidcSubject(iss, <subjectClaim>)`. It feeds the custodial key
// derivation, so per provider the subject claim is FROZEN once users exist:
//   - google:    `sub` (stable per Google account)
//   - microsoft: `oid` (stable per user across apps in a tenant; Microsoft's
//                `sub` is pairwise per client id, so a new app registration
//                would rotate everyone)
//   - generic:   `sub` unless AUTH_OIDC_<ID>_SUBJECT_CLAIM says otherwise.

import type { EnvLike } from './custody.js';
import { normalizeEmail, emailDomain } from './magic-link.js';

export interface OidcProviderConfig {
  /** URL-safe id used in routes: /api/auth/oidc/<id>/login. */
  id: string;
  /** Button label. */
  label: string;
  /**
   * Expected `iss`. May contain `{tenantid}` (Microsoft multi-tenant), which
   * is filled from the token's `tid` claim.
   */
  issuer: string;
  /** OpenID discovery document URL. */
  discoveryUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  subjectClaim: string;
  /** Microsoft: tenant ids allowed when the issuer is a template. Empty = any. */
  allowedTenants: string[];
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function list(v: string | undefined): string[] {
  return (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Providers named in AUTH_OIDC_PROVIDERS (comma-separated ids). Per id
 * (upper-cased, `-` → `_`):
 *   AUTH_OIDC_<ID>_CLIENT_ID, AUTH_OIDC_<ID>_CLIENT_SECRET   required
 *   AUTH_OIDC_<ID>_ISSUER          required unless id is google/microsoft
 *   AUTH_OIDC_<ID>_TENANT          microsoft: tenant id, or organizations
 *                                  (default) / common
 *   AUTH_OIDC_<ID>_ALLOWED_TENANTS microsoft multi-tenant: allowed `tid`s
 *   AUTH_OIDC_<ID>_LABEL, _SCOPE, _SUBJECT_CLAIM, _DISCOVERY_URL   optional
 * Incomplete providers are skipped and reported in `errors`.
 */
export function oidcProvidersFromEnv(env: EnvLike): { providers: OidcProviderConfig[]; errors: string[] } {
  const providers: OidcProviderConfig[] = [];
  const errors: string[] = [];
  for (const rawId of list(env.AUTH_OIDC_PROVIDERS)) {
    const id = rawId.toLowerCase();
    if (!ID_RE.test(id) || id === 'telegram') {
      errors.push(`AUTH_OIDC_PROVIDERS: invalid provider id "${rawId}"`);
      continue;
    }
    const P = `AUTH_OIDC_${id.toUpperCase().replace(/-/g, '_')}_`;
    const get = (k: string) => (env[P + k] || '').trim();
    const clientId = get('CLIENT_ID');
    const clientSecret = get('CLIENT_SECRET');
    if (!clientId || !clientSecret) {
      errors.push(`OIDC provider "${id}": ${P}CLIENT_ID and ${P}CLIENT_SECRET are required`);
      continue;
    }

    let issuer = get('ISSUER');
    let label = get('LABEL');
    let subjectClaim = get('SUBJECT_CLAIM');
    let discoveryUrl = get('DISCOVERY_URL');
    const allowedTenants = list(env[P + 'ALLOWED_TENANTS']).map((t) => t.toLowerCase());

    if (id === 'google') {
      issuer ||= 'https://accounts.google.com';
      label ||= 'Google';
      subjectClaim ||= 'sub';
    } else if (id === 'microsoft') {
      const tenant = get('TENANT') || 'organizations';
      const host = 'https://login.microsoftonline.com';
      issuer ||= GUID_RE.test(tenant) ? `${host}/${tenant.toLowerCase()}/v2.0` : `${host}/{tenantid}/v2.0`;
      discoveryUrl ||= `${host}/${tenant}/v2.0/.well-known/openid-configuration`;
      label ||= 'Microsoft';
      subjectClaim ||= 'oid';
    }
    if (!issuer || !/^https:\/\//.test(issuer)) {
      errors.push(`OIDC provider "${id}": ${P}ISSUER must be an https URL`);
      continue;
    }
    discoveryUrl ||= `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
    providers.push({
      id,
      label: label || id,
      issuer,
      discoveryUrl,
      clientId,
      clientSecret,
      scope: get('SCOPE') || 'openid email profile',
      subjectClaim: subjectClaim || 'sub',
      allowedTenants,
    });
  }
  return { providers, errors };
}

/** Canonical custodial subject for an OIDC identity. FROZEN spelling. */
export function oidcSubject(issuer: string, subject: string): string {
  if (!issuer || !subject) throw new Error('oidcSubject: issuer and subject are required');
  return `${issuer}|${subject}`;
}

export interface OidcIdentity {
  /** `oidcSubject(iss, claim)` — the custodial subject. */
  subject: string;
  issuer: string;
  name?: string;
  email?: string;
  picture?: string;
}

export type OidcClaimsVerdict =
  | { ok: true; identity: OidcIdentity }
  | { ok: false; reason: string };

/**
 * Apply the identity rule to the claims of an id_token whose signature,
 * audience and expiry the server already verified.
 * `emailDomains` (org policy) requires a verified email in one of them.
 */
export function acceptIdTokenClaims(
  provider: OidcProviderConfig,
  claims: Record<string, unknown>,
  policy: { emailDomains?: readonly string[] } = {},
): OidcClaimsVerdict {
  const iss = typeof claims.iss === 'string' ? claims.iss : '';
  let expected = provider.issuer;
  if (expected.includes('{tenantid}')) {
    const tid = typeof claims.tid === 'string' ? claims.tid.toLowerCase() : '';
    if (!GUID_RE.test(tid)) return { ok: false, reason: 'token has no tenant id' };
    if (provider.allowedTenants.length && !provider.allowedTenants.includes(tid)) {
      return { ok: false, reason: 'tenant not allowed' };
    }
    expected = expected.replace('{tenantid}', tid);
  }
  if (!iss || iss !== expected) return { ok: false, reason: 'unexpected issuer' };

  const raw = claims[provider.subjectClaim];
  const sub = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
  if (!sub) return { ok: false, reason: `token has no ${provider.subjectClaim} claim` };

  // Microsoft puts the sign-in address in `email` (optional claim) or
  // `preferred_username`; both are tenant-managed.
  const emailRaw =
    typeof claims.email === 'string'
      ? claims.email
      : typeof claims.preferred_username === 'string' && claims.preferred_username.includes('@')
        ? claims.preferred_username
        : undefined;
  const email = normalizeEmail(emailRaw) ?? undefined;

  const domains = (policy.emailDomains ?? []).map((d) => d.toLowerCase());
  if (domains.length) {
    if (!email) return { ok: false, reason: 'no email to check against the allowed domains' };
    if (claims.email_verified === false || claims.email_verified === 'false') {
      return { ok: false, reason: 'email is not verified' };
    }
    if (!domains.includes(emailDomain(email))) return { ok: false, reason: 'email domain not allowed' };
  }

  return {
    ok: true,
    identity: {
      subject: oidcSubject(iss, sub),
      issuer: iss,
      name: typeof claims.name === 'string' ? claims.name : undefined,
      email,
      picture: typeof claims.picture === 'string' ? claims.picture : undefined,
    },
  };
}
