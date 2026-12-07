// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The tenant NIP-46 signer's contract: the rules the web server and the
// signer service (`@holons/signer`) must agree on.
//
//   - subject ids          `telegram:<id>` | `email:<addr>` | `oidc:<iss|sub>`
//                          (the session cookie's `sub` spelling)
//   - kind policy          which event kinds a role's clients may have signed
//   - control channel      HMAC-signed HTTP from the web server to the
//                          signer (authorize / revoke / suspend / rotate)
//   - bunker pointer       the `bunker://` URL a browser connects with
//   - key rotation proof   the old key's signed word that names the new key,
//                          which `@holons/core/org` `reseatRotatedKey` turns
//                          into `_members` seats
//
// In the org edition the browser never receives a user's secret key: it
// generates a throwaway client key, the web server asks the signer to
// authorize that key for the signed-in subject, and every signature and
// NIP-44 operation travels as NIP-46 (kind 24133) over the tenant relay.

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, randomBytes } from '@noble/hashes/utils';
import { verifyEvent, type Event } from 'nostr-tools/pure';
import type { CustodialProvider, CustodialSubject } from './custody.js';

const enc = new TextEncoder();
const HEX64 = /^[0-9a-f]{64}$/;

/** NIP-46 request/response kind. */
export const NIP46_KIND = 24133;

// ---------------------------------------------------------------------------
// Subjects
// ---------------------------------------------------------------------------

/** The signer's row id for a custodial subject (the session `sub` spelling). */
export function signerSubjectId(s: CustodialSubject): string {
  if (!s?.provider || !s.subject) throw new Error('signerSubjectId: provider and subject are required');
  return `${s.provider}:${s.subject}`;
}

/** Inverse of `signerSubjectId`; null for anything that is not custodial. */
export function parseSignerSubjectId(id: string): CustodialSubject | null {
  const m = /^(telegram|email|oidc|whatsapp|signal):(.+)$/.exec(String(id ?? ''));
  return m ? { provider: m[1] as CustodialProvider, subject: m[2] } : null;
}

// ---------------------------------------------------------------------------
// Kind policy
// ---------------------------------------------------------------------------

/**
 * Every kind a Holons client signs as its user:
 *   30078 records, 1808 append-only logs, 13 NIP-59 seals (NIP-17 DMs and
 *   key grants; the 1059 wrap is signed by a throwaway key, 14 is an
 *   unsigned rumor, both listed for clients that ask), 22242 NIP-42 AUTH,
 *   24133 NIP-46, 0 profiles, 31923/31925 NIP-52, 30402 listings,
 *   30003 sets, 9021 join requests, 5 deletions, 28934/28936 NIP-43 relay
 *   join and leave requests.
 */
export const SIGNER_DEFAULT_KINDS: readonly number[] = [
  30078, 1808, 1059, 13, 14, 22242, 24133, 0, 31923, 31925, 30402, 30003, 9021, 5, 28934, 28936,
];

/** Roles a client may be authorized under (the org RBAC ladder). */
export type SignerRole = 'owner' | 'admin' | 'manager' | 'member' | 'guest' | 'viewer';

/**
 * Kinds per role. The relay and the holons' `_members` folds decide what a
 * write MEANS; this table bounds what a stolen client key can make the
 * signer produce. A viewer still authenticates, keeps its own vault copies
 * (30078), accepts grants (13) and edits its profile.
 */
export const SIGNER_ROLE_KINDS: Readonly<Record<SignerRole, readonly number[]>> = {
  owner: SIGNER_DEFAULT_KINDS,
  admin: SIGNER_DEFAULT_KINDS,
  manager: SIGNER_DEFAULT_KINDS,
  member: SIGNER_DEFAULT_KINDS,
  guest: SIGNER_DEFAULT_KINDS,
  viewer: [22242, 24133, 30078, 13, 0, 5, 28934, 28936],
};

export function isSignerRole(r: unknown): r is SignerRole {
  return typeof r === 'string' && r in SIGNER_ROLE_KINDS;
}

/** The kinds `role` may sign, with an optional deployment override table. */
export function signerKindsFor(
  role: string | null | undefined,
  overrides: Partial<Record<string, readonly number[]>> = {},
): readonly number[] {
  const r = isSignerRole(role) ? role : 'member';
  return overrides[r] ?? SIGNER_ROLE_KINDS[r];
}

// ---------------------------------------------------------------------------
// Control channel (web server → signer)
// ---------------------------------------------------------------------------

export const CONTROL_AUTH_SCHEME = 'Holons-HMAC';
/** Accepted clock skew of a signed control request, seconds. */
export const CONTROL_MAX_SKEW_S = 300;

function canonical(method: string, path: string, ts: number, nonce: string, body: string): Uint8Array {
  const bodyHash = bytesToHex(sha256(enc.encode(body)));
  return enc.encode(`${method.toUpperCase()}\n${path}\n${ts}\n${nonce}\n${bodyHash}`);
}

function macHex(secret: string, msg: Uint8Array): string {
  return bytesToHex(hmac(sha256, enc.encode(secret), msg));
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The `Authorization` header value for a control request. */
export function signControlRequest(opts: {
  secret: string;
  method: string;
  path: string;
  body: string;
  now?: number;
  nonce?: string;
}): string {
  if (!opts.secret || opts.secret.length < 32) throw new Error('signControlRequest: SIGNER_API_SECRET must be at least 32 characters');
  const ts = opts.now ?? Math.floor(Date.now() / 1000);
  const nonce = opts.nonce ?? bytesToHex(randomBytes(16));
  const sig = macHex(opts.secret, canonical(opts.method, opts.path, ts, nonce, opts.body));
  return `${CONTROL_AUTH_SCHEME} ts=${ts},nonce=${nonce},sig=${sig}`;
}

export type ControlVerdict = { ok: true; nonce: string } | { ok: false; reason: string };

/**
 * Check a control request. `seen(nonce)` returns true when the nonce was
 * already used (and records it otherwise): a captured request cannot be
 * replayed inside the skew window.
 */
export function verifyControlRequest(opts: {
  secret: string;
  method: string;
  path: string;
  body: string;
  header: string | null | undefined;
  now?: number;
  seen?: (nonce: string) => boolean;
}): ControlVerdict {
  const h = String(opts.header ?? '');
  const m = new RegExp(`^${CONTROL_AUTH_SCHEME} ts=(\\d+),nonce=([0-9a-f]{16,64}),sig=([0-9a-f]{64})$`).exec(h);
  if (!m) return { ok: false, reason: 'missing or malformed authorization' };
  const ts = Number(m[1]);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > CONTROL_MAX_SKEW_S) return { ok: false, reason: 'stale request' };
  const want = macHex(opts.secret, canonical(opts.method, opts.path, ts, m[2], opts.body));
  if (!timingSafeEqualHex(want, m[3])) return { ok: false, reason: 'bad signature' };
  if (opts.seen?.(m[2])) return { ok: false, reason: 'replayed request' };
  return { ok: true, nonce: m[2] };
}

/** POST /v1/authorize — let `clientPubkey` sign as `subject` until `expiresAt`. */
export interface SignerAuthorizeRequest {
  subject: string;
  clientPubkey: string;
  role?: SignerRole;
  /** Unix seconds; the signer caps it with its own maximum. */
  expiresAt?: number;
  /** The web session's id, recorded with the grant (audit only). */
  sessionId?: string;
}

export interface SignerAuthorizeResponse {
  /** The user's pubkey (what `get_public_key` answers). */
  pubkey: string;
  /** `bunker://<SIGNER_PUBKEY>?relay=…&secret=…` — single-use secret. */
  bunker: string;
  expiresAt: number;
}

/** POST /v1/revoke — one client, or every client of the subject. */
export interface SignerRevokeRequest {
  subject: string;
  clientPubkey?: string;
  all?: boolean;
}

/** POST /v1/subjects/rotate — the old key's proof naming the new key. */
export interface SignerRotateResponse {
  from: string;
  to: string;
  proof: Event;
}

/** A typed client for the control API (the web server's side of the channel). */
export interface SignerControlClient {
  readonly signerPubkey: string | null;
  authorize(req: SignerAuthorizeRequest): Promise<SignerAuthorizeResponse>;
  revoke(req: SignerRevokeRequest): Promise<{ revoked: number }>;
  ensure(subject: string): Promise<{ pubkey: string; created: boolean }>;
  suspend(subject: string): Promise<{ ok: boolean; revoked: number }>;
  /** Offboarding by member key: suspend whichever subject holds `pubkey`. */
  suspendPubkey(pubkey: string): Promise<{ ok: boolean; revoked: number }>;
  resume(subject: string): Promise<{ ok: boolean; revoked: number }>;
  rotate(subject: string): Promise<SignerRotateResponse>;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/**
 * Build the control client. `url` is the signer's private base URL
 * (SIGNER_URL), `secret` SIGNER_API_SECRET, `signerPubkey` SIGNER_PUBKEY
 * (checked against every bunker URL the signer hands back).
 */
export function createSignerControlClient(opts: {
  url: string;
  secret: string;
  signerPubkey?: string | null;
  fetch?: FetchLike;
}): SignerControlClient {
  const base = String(opts.url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('SIGNER_URL must be an http(s) URL');
  if (!opts.secret || opts.secret.length < 32) throw new Error('SIGNER_API_SECRET must be at least 32 characters');
  const f: FetchLike = opts.fetch ?? ((u, i) => (globalThis.fetch as unknown as FetchLike)(u, i));
  const pinned = opts.signerPubkey ? String(opts.signerPubkey).toLowerCase() : null;
  async function call<T>(path: string, input: unknown): Promise<T> {
    const body = JSON.stringify(input ?? {});
    const res = await f(`${base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: signControlRequest({ secret: opts.secret, method: 'POST', path, body }),
      },
      body,
    });
    const out = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(`signer ${path}: ${out?.error ?? res.status}`);
    return out;
  }
  return {
    signerPubkey: pinned,
    async authorize(req) {
      const out = await call<SignerAuthorizeResponse>('/v1/authorize', req);
      const bp = parseBunkerUrl(out.bunker);
      if (!bp) throw new Error('signer /v1/authorize: no bunker URL in the answer');
      if (pinned && bp.pubkey !== pinned) throw new Error('signer /v1/authorize: the bunker is not SIGNER_PUBKEY');
      return out;
    },
    revoke: (req) => call('/v1/revoke', req),
    ensure: (subject) => call('/v1/subjects/ensure', { subject }),
    suspend: (subject) => call('/v1/subjects/suspend', { subject }),
    suspendPubkey: (pubkey) => call('/v1/subjects/suspend', { pubkey }),
    resume: (subject) => call('/v1/subjects/resume', { subject }),
    rotate: (subject) => call('/v1/subjects/rotate', { subject }),
  };
}

// ---------------------------------------------------------------------------
// Bunker pointer
// ---------------------------------------------------------------------------

export interface BunkerPointerLike {
  pubkey: string;
  relays: string[];
  secret: string | null;
}

/** `bunker://<pubkey>?relay=…&secret=…` (NIP-46). */
export function bunkerUrl(bp: BunkerPointerLike): string {
  if (!HEX64.test(bp.pubkey)) throw new Error('bunkerUrl: the signer pubkey must be 64-hex');
  const q = new URLSearchParams();
  for (const r of bp.relays) q.append('relay', r);
  if (bp.secret) q.set('secret', bp.secret);
  return `bunker://${bp.pubkey}?${q.toString()}`;
}

/** Parse a `bunker://` URL (no NIP-05 lookups); null when it is not one. */
export function parseBunkerUrl(url: string): BunkerPointerLike | null {
  const m = /^bunker:\/\/([0-9a-f]{64})\??([^#]*)$/.exec(String(url ?? '').trim());
  if (!m) return null;
  const q = new URLSearchParams(m[2]);
  const relays = q.getAll('relay').filter(Boolean);
  if (!relays.length) return null;
  return { pubkey: m[1], relays, secret: q.get('secret') };
}

// ---------------------------------------------------------------------------
// Key rotation proof
// ---------------------------------------------------------------------------

/** Topic tag of a key-rotation proof. Frozen. */
export const KEY_ROTATION_TAG = 'holons-key-rotation';
/** The proof's kind: a regular, never-published note (it rides in requests). */
export const KEY_ROTATION_KIND = 1;

/** The unsigned proof the OLD key signs: "my successor is `newPubkey`". */
export function keyRotationTemplate(opts: { newPubkey: string; now?: number }): {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
} {
  const to = String(opts.newPubkey).toLowerCase();
  if (!HEX64.test(to)) throw new Error('keyRotationTemplate: newPubkey must be 64-hex');
  return {
    kind: KEY_ROTATION_KIND,
    created_at: opts.now ?? Math.floor(Date.now() / 1000),
    tags: [
      ['t', KEY_ROTATION_TAG],
      ['p', to, '', 'successor'],
    ],
    content: `${KEY_ROTATION_TAG}:${to}`,
  };
}

/** `{ from, to, at }` for a valid, signed rotation proof; null otherwise. */
export function verifyKeyRotationProof(event: Event | null | undefined): { from: string; to: string; at: number } | null {
  if (!event || event.kind !== KEY_ROTATION_KIND) return null;
  if (!(event.tags || []).some((t) => t[0] === 't' && t[1] === KEY_ROTATION_TAG)) return null;
  const p = (event.tags || []).find((t) => t[0] === 'p' && t[3] === 'successor');
  const to = String(p?.[1] ?? '').toLowerCase();
  if (!HEX64.test(to) || to === event.pubkey) return null;
  if (event.content !== `${KEY_ROTATION_TAG}:${to}`) return null;
  // A plain copy: nostr-tools caches a verdict on the object itself, and a
  // spread of a verified event carries that cache onto forged fields.
  const { id, pubkey, created_at, kind, tags, content, sig } = event;
  try {
    if (!verifyEvent({ id, pubkey, created_at, kind, tags, content, sig })) return null;
  } catch {
    return null;
  }
  return { from: event.pubkey, to, at: event.created_at };
}
