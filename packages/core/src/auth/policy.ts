// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Deployment auth policy: which sign-in methods exist, whether users may see
// or bring raw keys, which email domains may join, and how long sessions
// live. One rule shared by the server (enforces) and the UIs (render).
//
// Community edition (default — no env set) is exactly today's behaviour:
// every method available, key export allowed, 30-day sliding sessions.
// Org (Business) edition (HOLONS_EDITION=org): people sign in through Holons
// ID, which hands their key to the device, or with a passkey or their own
// key. Telegram, chat apps and wallets are off unless a deployment opts in.
// AUTH_CUSTODIAL_ONLY=true still turns the self-custody methods off.

import { parseEdition, type Edition } from '../edition/features.js';
import type { EnvLike } from './custody.js';
import { normalizeEmail, emailDomain } from './magic-link.js';
import { BUSINESS_SESSION_POLICY, COMMUNITY_SESSION_POLICY, type SessionPolicy } from './session.js';

export type LoginMethod = 'telegram' | 'email' | 'oidc' | 'whatsapp' | 'signal' | 'passkey' | 'nostr' | 'ethereum';

export const LOGIN_METHODS: readonly LoginMethod[] = [
  'telegram',
  'email',
  'oidc',
  'whatsapp',
  'signal',
  'passkey',
  'nostr',
  'ethereum',
];

/** Methods where the user holds the key (the server never sees it). */
export const SELF_CUSTODY_METHODS: readonly LoginMethod[] = ['passkey', 'nostr', 'ethereum'];

export interface AuthPolicy {
  edition: Edition;
  /** Methods the deployment allows (a method still needs server config to appear). */
  methods: Record<LoginMethod, boolean>;
  /** Only server-custodied keys: self-custody methods are off, whatever `methods` says. */
  custodialOnly: boolean;
  /** May the UI reveal/export the signing key (nsec) or switch to another key? */
  allowKeyExport: boolean;
  /** Email/OIDC sign-ins restricted to these domains. Empty = any. */
  emailDomains: string[];
  session: SessionPolicy;
  /**
   * Where custodial keys live:
   *  - `derived` (community default): the web server derives the key with
   *    its KeyCustody and hands it to the browser;
   *  - `signer`: a NIP-46 signer holds it (Holons ID's vault); the
   *    browser gets a client key the signer authorized, never the user key.
   */
  keyCustody: KeyCustodyMode;
}

export type KeyCustodyMode = 'derived' | 'signer';

export interface AuthPolicyInput {
  edition?: Edition;
  methods?: Partial<Record<LoginMethod, boolean>>;
  custodialOnly?: boolean;
  allowKeyExport?: boolean;
  emailDomains?: string[];
  session?: Partial<SessionPolicy>;
  keyCustody?: KeyCustodyMode;
}

/** Edition defaults, then explicit overrides. */
export function resolveAuthPolicy(input: AuthPolicyInput = {}): AuthPolicy {
  const edition: Edition = parseEdition(input.edition) ?? 'community';
  const org = edition === 'org';
  const methods: Record<LoginMethod, boolean> = {
    telegram: !org,
    email: true,
    oidc: true,
    // Chat apps sign in through the deployment's bot, like Telegram: opt-in on org.
    whatsapp: !org,
    signal: !org,
    // The key is the person's in every edition (Holons ID gives it to the device).
    passkey: true,
    nostr: true,
    ethereum: !org,
    ...(input.methods ?? {}),
  };
  const custodialOnly = input.custodialOnly ?? false;
  if (custodialOnly) for (const m of SELF_CUSTODY_METHODS) methods[m] = false;
  const base = org ? BUSINESS_SESSION_POLICY : COMMUNITY_SESSION_POLICY;
  return {
    edition,
    methods,
    custodialOnly,
    allowKeyExport: input.allowKeyExport ?? !custodialOnly,
    emailDomains: (input.emailDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean),
    // Keys are the person's (Holons ID hands them to the device); a server
    // derives only its own. Holons ID pins `signer` for its vault.
    keyCustody: input.keyCustody ?? 'derived',
    session: {
      idleTtlS: positive(input.session?.idleTtlS) ?? base.idleTtlS,
      absoluteTtlS: nonNegative(input.session?.absoluteTtlS) ?? base.absoluteTtlS,
    },
  };
}

function positive(n: number | undefined): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}
function nonNegative(n: number | undefined): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}
function bool(v: string | undefined): boolean | undefined {
  if (v == null || v.trim() === '') return undefined;
  return /^(1|true|yes|on)$/i.test(v.trim());
}
function num(v: string | undefined): number | undefined {
  if (v == null || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Policy from env:
 *   HOLONS_EDITION          community (default) | org — falls back to
 *                           VITE_HOLONS_EDITION so one variable sets both
 *                           the edition's UI and its auth policy
 *   AUTH_METHODS            explicit allow-list, e.g. "email,oidc,telegram,whatsapp"
 *   AUTH_CUSTODIAL_ONLY     true|false (default false)
 *   AUTH_ALLOW_KEY_EXPORT   true|false (default = !custodialOnly)
 *   AUTH_EMAIL_DOMAINS      "acme.coop,acme.it"
 *   AUTH_SESSION_IDLE_TTL_S, AUTH_SESSION_MAX_AGE_S (0 = no absolute cap)
 *   KEY_CUSTODY             signer → keys live in the tenant NIP-46 signer;
 *                           env | aws-kms | gcp-kms → derived here by that
 *                           adapter (custodyFromEnv). Unset → edition default
 *                           (default: derived, env).
 */
export function authPolicyFromEnv(env: EnvLike): AuthPolicy {
  const edition = parseEdition((env.HOLONS_EDITION || env.VITE_HOLONS_EDITION || '').trim().toLowerCase());
  let methods: Partial<Record<LoginMethod, boolean>> | undefined;
  const listed = (env.AUTH_METHODS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (listed.length) {
    methods = Object.fromEntries(LOGIN_METHODS.map((m) => [m, listed.includes(m)]));
  }
  return resolveAuthPolicy({
    edition,
    methods,
    custodialOnly: bool(env.AUTH_CUSTODIAL_ONLY),
    allowKeyExport: bool(env.AUTH_ALLOW_KEY_EXPORT),
    emailDomains: (env.AUTH_EMAIL_DOMAINS || '').split(','),
    session: { idleTtlS: num(env.AUTH_SESSION_IDLE_TTL_S), absoluteTtlS: num(env.AUTH_SESSION_MAX_AGE_S) },
    keyCustody: keyCustodyMode(env.KEY_CUSTODY),
  });
}

/** KEY_CUSTODY → where keys live. Any adapter name means "derived here". */
function keyCustodyMode(v: string | undefined): KeyCustodyMode | undefined {
  const s = (v || '').trim().toLowerCase();
  if (!s) return undefined;
  return s === 'signer' ? 'signer' : 'derived';
}

export function isMethodAllowed(policy: AuthPolicy, method: LoginMethod): boolean {
  if (policy.custodialOnly && SELF_CUSTODY_METHODS.includes(method)) return false;
  return policy.methods[method] === true;
}

/** Is this address allowed to sign in under the domain policy? */
export function isEmailAllowed(policy: AuthPolicy, email: string): boolean {
  const e = normalizeEmail(email);
  if (!e) return false;
  return policy.emailDomains.length === 0 || policy.emailDomains.includes(emailDomain(e));
}

/** What a sign-in screen needs to know. Non-secret; safe to serve publicly. */
export interface PublicAuthConfig {
  edition: Edition;
  /** Methods that are both allowed AND configured on this server. */
  methods: LoginMethod[];
  oidcProviders: { id: string; label: string }[];
  allowKeyExport: boolean;
  custodialOnly: boolean;
}

/**
 * Combine policy with what the server actually has configured.
 * `configured` lists server-side readiness (Telegram client id, an email
 * transport, ≥1 OIDC provider, a chat bot's number); self-custody methods
 * need no server config.
 */
export function publicAuthConfig(
  policy: AuthPolicy,
  configured: {
    telegram: boolean;
    email: boolean;
    oidcProviders: { id: string; label: string }[];
    whatsapp?: boolean;
    signal?: boolean;
  },
): PublicAuthConfig {
  const ready: Record<LoginMethod, boolean> = {
    telegram: configured.telegram,
    email: configured.email,
    oidc: configured.oidcProviders.length > 0,
    whatsapp: configured.whatsapp === true,
    signal: configured.signal === true,
    passkey: true,
    nostr: true,
    ethereum: true,
  };
  const methods = LOGIN_METHODS.filter((m) => isMethodAllowed(policy, m) && ready[m]);
  return {
    edition: policy.edition,
    methods,
    oidcProviders: methods.includes('oidc') ? configured.oidcProviders.map(({ id, label }) => ({ id, label })) : [],
    allowKeyExport: policy.allowKeyExport,
    custodialOnly: policy.custodialOnly,
  };
}

/** Client fallback when the config endpoint is unreachable: today's community UI. */
export const DEFAULT_PUBLIC_AUTH_CONFIG: PublicAuthConfig = Object.freeze({
  edition: 'community',
  methods: ['telegram', 'passkey', 'nostr', 'ethereum'],
  oidcProviders: [],
  allowKeyExport: true,
  custodialOnly: false,
}) as PublicAuthConfig;
