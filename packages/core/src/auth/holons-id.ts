// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The client half of Holons ID (`apps/id`), for any app that signs people in
// with it and keeps their key on the device (`custody: "device"`).
//
// The round trip is OAuth's code + PKCE with one addition: the app makes a
// CLIENT key for the trip, and the vault seals the person's key to it.
//
//   app:     client key, verifier, state → kept until the browser is back
//   browser: <id>/authorize?client_id=…&redirect_uri=…&code_challenge=…&state=…
//   person:  signs in there (email code, Google, Telegram, a chat app…)
//   browser: back at redirect_uri with ?code=…&state=…
//   app:     POST <id>/token {code, code_verifier, client_pubkey}
//            → sealed_key, opened with the client key (`openReleasedKey`)
//
// Only the pure parts live here: the trip, the addresses, reading the
// answers. Where the trip is kept, how the browser leaves and comes back,
// and what the app does with the key are the app's.

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { getPublicKey } from 'nostr-tools/pure';
import { openReleasedKey, sealAdoptedKey, type AdoptedKey } from './signer.js';

const HEX64 = /^[0-9a-f]{64}$/;

/** How long a trip may take before its return is ignored (the code itself lives 2 minutes). */
export const HOLONS_ID_TRIP_TTL_MS = 30 * 60_000;

/** The service's origin from a configured address: https, or localhost in dev. Null otherwise. */
export function holonsIdOrigin(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.hostname === 'localhost' || u.hostname === '127.0.0.1' ? u.origin : null;
  } catch {
    return null;
  }
}

/** A trip in progress: what the app keeps until the browser returns. */
export interface HolonsIdTrip {
  /** Hex secret of the client key the vault seals to. */
  client: string;
  verifier: string;
  state: string;
  redirect: string;
  /** Where the person was when they left, to put them back. */
  back: string;
  /** A key the person brings, already sealed to the vault. */
  key?: AdoptedKey;
  at: number;
}

export interface HolonsIdStart {
  base: string;
  clientId: string;
  redirectUri: string;
  back?: string;
  /** An address to start with. */
  email?: string;
  /** A way in already chosen here ("google", "telegram"…). */
  method?: string;
  /** The interface language, so the page there speaks it too. */
  lang?: string;
  /** Put THIS key in the vault (hex secret), sealed to `vaultPubkey`. */
  bring?: { secretKey: string; vaultPubkey: string };
  now?: number;
}

const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** The PKCE S256 challenge of a verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(d));
}

/** Start a trip: what to keep, and the address to send the browser to. */
export async function beginHolonsIdTrip(opts: HolonsIdStart): Promise<{ trip: HolonsIdTrip; url: string }> {
  const trip: HolonsIdTrip = {
    client: bytesToHex(random(32)),
    verifier: b64url(random(32)),
    state: b64url(random(16)),
    redirect: opts.redirectUri,
    back: opts.back ?? '',
    ...(opts.bring ? { key: sealAdoptedKey(hexToBytes(opts.bring.secretKey), opts.bring.vaultPubkey) } : {}),
    at: opts.now ?? Date.now(),
  };
  const q = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: trip.redirect,
    response_type: 'code',
    code_challenge: await pkceChallenge(trip.verifier),
    code_challenge_method: 'S256',
    state: trip.state,
  });
  if (opts.email) q.set('login_hint', opts.email);
  if (opts.method) q.set('method', opts.method);
  if (opts.lang) q.set('ui_locales', opts.lang);
  return { trip, url: `${opts.base}/authorize?${q}` };
}

/** A return from Holons ID, read off the address the browser came back to. Null when it is not one. */
export function readHolonsIdReturn(
  returned: string,
): { code: string | null; error: string | null; state: string } | null {
  let url: URL;
  try {
    url = new URL(returned);
  } catch {
    return null;
  }
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');
  const state = url.searchParams.get('state');
  if ((!code && !error) || !state) return null;
  return { code, error, state };
}

/**
 * The kept trip, if a return belongs to it. A return naming another state
 * leaves the trip alone: a stray (or hostile) link must not cancel a sign-in
 * in progress. A trip too old to come back, or unreadable, is not one.
 */
export function tripFor(raw: unknown, state: string, now = Date.now()): HolonsIdTrip | null {
  const t = raw as HolonsIdTrip | null;
  if (!t || typeof t !== 'object' || t.state !== state) return null;
  if (!HEX64.test(String(t.client)) || typeof t.verifier !== 'string' || typeof t.redirect !== 'string') return null;
  return now - Number(t.at) < HOLONS_ID_TRIP_TTL_MS ? t : null;
}

/** Why a return failed, in a word an app can translate. */
export type HolonsIdProblem =
  | 'cancelled'
  /** The address already has an identity, and it is not the key brought. */
  | 'has-identity'
  /** The key brought already belongs to another account. */
  | 'key-taken'
  | 'failed';

export class HolonsIdError extends Error {
  constructor(
    public readonly problem: HolonsIdProblem,
    /** For `has-identity`: whose it is. */
    public readonly pubkey?: string,
  ) {
    super(problem);
    this.name = 'HolonsIdError';
  }
}

/** The person's key, as a finished trip gives it. */
export interface HolonsIdKey {
  /** Hex secret. */
  secretKey: string;
  pubkey: string;
  name?: string;
  email?: string;
  /** The account was made just now. */
  created: boolean;
  /** The key was the one the app brought. */
  brought: boolean;
}

/**
 * Turn a `/token` answer into the person's key. Only a key that opens with
 * the trip's client key, and is the key it claims to be, is taken: nothing
 * else the server says is trusted.
 */
export function readHolonsIdToken(trip: HolonsIdTrip, status: number, body: unknown): HolonsIdKey {
  const b = (body ?? {}) as {
    pubkey?: string;
    sealed_key?: string;
    created?: boolean;
    profile?: { name?: string; email?: string };
    error?: string;
  };
  if (status === 409 && b.error === 'account_exists') throw new HolonsIdError('has-identity', b.pubkey);
  if (status === 409 && b.error === 'key_taken') throw new HolonsIdError('key-taken');
  const clientSecretKey = hexToBytes(trip.client);
  const secret =
    status >= 200 && status < 300
      ? openReleasedKey({ sealed: b.sealed_key, pubkey: b.pubkey, clientSecretKey })
      : null;
  clientSecretKey.fill(0);
  if (!secret) throw new HolonsIdError('failed');
  const pubkey = String(b.pubkey).toLowerCase();
  if (trip.key && trip.key.pubkey !== pubkey) throw new HolonsIdError('failed');
  return {
    secretKey: secret,
    pubkey,
    name: b.profile?.name?.trim() || undefined,
    email: b.profile?.email?.trim() || undefined,
    created: b.created === true,
    brought: !!trip.key,
  };
}

/** The body of `POST <id>/token` for a trip and the code it came back with. */
export function holonsIdTokenRequest(trip: HolonsIdTrip, clientId: string, code: string): Record<string, unknown> {
  return {
    client_id: clientId,
    redirect_uri: trip.redirect,
    code,
    code_verifier: trip.verifier,
    client_pubkey: getPublicKey(hexToBytes(trip.client)),
    ...(trip.key ? { key: trip.key } : {}),
  };
}

/** Finish a trip: exchange the code, open the key. Errors are `HolonsIdError`. */
export async function finishHolonsIdTrip(opts: {
  base: string;
  clientId: string;
  trip: HolonsIdTrip;
  returned: { code: string | null; error: string | null };
  fetch?: typeof fetch;
}): Promise<HolonsIdKey> {
  const { returned, trip } = opts;
  if (returned.error) throw new HolonsIdError(returned.error === 'access_denied' ? 'cancelled' : 'failed');
  if (!returned.code) throw new HolonsIdError('failed');
  const f = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(`${opts.base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(holonsIdTokenRequest(trip, opts.clientId, returned.code)),
    });
  } catch {
    throw new HolonsIdError('failed');
  }
  return readHolonsIdToken(trip, res.status, await res.json().catch(() => ({})));
}

/** What the service offers an app (`GET <id>/config?client_id=…`). */
export interface HolonsIdConfig {
  /** Ways in to show, in order: "email", an OIDC provider id, "telegram"… */
  methods: string[];
  providers: { id: string; label: string }[];
  /** The vault's key, to seal a key the person brings. */
  vaultPubkey: string | null;
  /** A passkey may be added to the account, and then sign in by itself. */
  passkey: boolean;
}

export function readHolonsIdConfig(body: unknown): HolonsIdConfig {
  const b = (body ?? {}) as Record<string, unknown>;
  const vault = String(b.vault_pubkey ?? '').toLowerCase();
  return {
    methods: Array.isArray(b.methods) ? b.methods.filter((m): m is string => typeof m === 'string') : [],
    providers: Array.isArray(b.providers)
      ? (b.providers as { id?: unknown; label?: unknown }[])
          .filter((p) => typeof p?.id === 'string' && typeof p?.label === 'string')
          .map((p) => ({ id: p.id as string, label: p.label as string }))
      : [],
    vaultPubkey: HEX64.test(vault) ? vault : null,
    passkey: b.passkey === true,
  };
}
