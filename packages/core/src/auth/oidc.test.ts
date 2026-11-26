// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { oidcProvidersFromEnv, oidcSubject, acceptIdTokenClaims, type OidcProviderConfig } from './oidc.js';

const TID = '72f988bf-86f1-41af-91ab-2d7cd011db47';

describe('oidcProvidersFromEnv', () => {
  it('is empty when unset', () => {
    expect(oidcProvidersFromEnv({})).toEqual({ providers: [], errors: [] });
  });

  it('fills Google and Microsoft presets', () => {
    const { providers, errors } = oidcProvidersFromEnv({
      AUTH_OIDC_PROVIDERS: 'google, microsoft',
      AUTH_OIDC_GOOGLE_CLIENT_ID: 'g-id',
      AUTH_OIDC_GOOGLE_CLIENT_SECRET: 'g-secret',
      AUTH_OIDC_MICROSOFT_CLIENT_ID: 'm-id',
      AUTH_OIDC_MICROSOFT_CLIENT_SECRET: 'm-secret',
    });
    expect(errors).toEqual([]);
    const [g, m] = providers;
    expect(g).toMatchObject({
      id: 'google',
      label: 'Google',
      issuer: 'https://accounts.google.com',
      discoveryUrl: 'https://accounts.google.com/.well-known/openid-configuration',
      subjectClaim: 'sub',
      scope: 'openid email profile',
    });
    expect(m).toMatchObject({
      id: 'microsoft',
      issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
      discoveryUrl: 'https://login.microsoftonline.com/organizations/v2.0/.well-known/openid-configuration',
      subjectClaim: 'oid',
    });
  });

  it('pins a single Microsoft tenant to an exact issuer', () => {
    const { providers } = oidcProvidersFromEnv({
      AUTH_OIDC_PROVIDERS: 'microsoft',
      AUTH_OIDC_MICROSOFT_CLIENT_ID: 'm',
      AUTH_OIDC_MICROSOFT_CLIENT_SECRET: 's',
      AUTH_OIDC_MICROSOFT_TENANT: TID,
    });
    expect(providers[0].issuer).toBe(`https://login.microsoftonline.com/${TID}/v2.0`);
  });

  it('accepts a generic issuer and reports incomplete or invalid ones', () => {
    const { providers, errors } = oidcProvidersFromEnv({
      AUTH_OIDC_PROVIDERS: 'keycloak,broken,telegram,Bad_Id',
      AUTH_OIDC_KEYCLOAK_CLIENT_ID: 'k',
      AUTH_OIDC_KEYCLOAK_CLIENT_SECRET: 's',
      AUTH_OIDC_KEYCLOAK_ISSUER: 'https://sso.acme.coop/realms/acme',
      AUTH_OIDC_KEYCLOAK_LABEL: 'Acme SSO',
      AUTH_OIDC_BROKEN_CLIENT_ID: 'x',
    });
    expect(providers).toHaveLength(1);
    expect(providers[0]).toMatchObject({
      id: 'keycloak',
      label: 'Acme SSO',
      discoveryUrl: 'https://sso.acme.coop/realms/acme/.well-known/openid-configuration',
    });
    expect(errors).toHaveLength(3);
  });
});

const google: OidcProviderConfig = {
  id: 'google',
  label: 'Google',
  issuer: 'https://accounts.google.com',
  discoveryUrl: '',
  clientId: 'g',
  clientSecret: 's',
  scope: 'openid email profile',
  subjectClaim: 'sub',
  allowedTenants: [],
};
const microsoft: OidcProviderConfig = {
  ...google,
  id: 'microsoft',
  issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
  subjectClaim: 'oid',
};

describe('acceptIdTokenClaims', () => {
  it('maps a Google token to iss|sub', () => {
    const v = acceptIdTokenClaims(google, {
      iss: 'https://accounts.google.com',
      sub: '1234',
      email: 'Ada@Acme.coop',
      email_verified: true,
      name: 'Ada',
      picture: 'https://p',
    });
    expect(v).toEqual({
      ok: true,
      identity: {
        subject: oidcSubject('https://accounts.google.com', '1234'),
        issuer: 'https://accounts.google.com',
        name: 'Ada',
        email: 'ada@acme.coop',
        picture: 'https://p',
      },
    });
    expect(oidcSubject('https://accounts.google.com', '1234')).toBe('https://accounts.google.com|1234');
  });

  it('rejects the wrong issuer or a missing subject claim', () => {
    expect(acceptIdTokenClaims(google, { iss: 'https://evil', sub: '1' }).ok).toBe(false);
    expect(acceptIdTokenClaims(google, { iss: 'https://accounts.google.com' }).ok).toBe(false);
  });

  it('resolves the Microsoft tenant template from tid and uses oid', () => {
    const iss = `https://login.microsoftonline.com/${TID}/v2.0`;
    const v = acceptIdTokenClaims(microsoft, { iss, tid: TID, oid: 'o-1', sub: 'pairwise', preferred_username: 'a@acme.coop' });
    expect(v.ok && v.identity.subject).toBe(`${iss}|o-1`);
    expect(v.ok && v.identity.email).toBe('a@acme.coop');
    // tid/iss mismatch
    expect(
      acceptIdTokenClaims(microsoft, { iss, tid: '00000000-0000-0000-0000-000000000000', oid: 'o' }).ok,
    ).toBe(false);
    expect(acceptIdTokenClaims(microsoft, { iss, oid: 'o' }).ok).toBe(false);
  });

  it('enforces allowed tenants', () => {
    const iss = `https://login.microsoftonline.com/${TID}/v2.0`;
    const pinned = { ...microsoft, allowedTenants: ['11111111-1111-1111-1111-111111111111'] };
    expect(acceptIdTokenClaims(pinned, { iss, tid: TID, oid: 'o' })).toEqual({ ok: false, reason: 'tenant not allowed' });
  });

  it('applies the org email-domain policy', () => {
    const base = { iss: 'https://accounts.google.com', sub: '1' };
    const policy = { emailDomains: ['acme.coop'] };
    expect(acceptIdTokenClaims(google, { ...base, email: 'a@acme.coop', email_verified: true }, policy).ok).toBe(true);
    expect(acceptIdTokenClaims(google, { ...base, email: 'a@gmail.com', email_verified: true }, policy).ok).toBe(false);
    expect(acceptIdTokenClaims(google, { ...base, email: 'a@acme.coop', email_verified: false }, policy).ok).toBe(false);
    expect(acceptIdTokenClaims(google, base, policy).ok).toBe(false);
    expect(acceptIdTokenClaims(google, base).ok).toBe(true);
  });
});
