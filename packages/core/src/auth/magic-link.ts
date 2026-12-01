// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Email magic-link sign-in: token format, address normalization, the email
// body. Mail goes out through the notifications domain's EmailTransport.
//
// Token = base64url(JSON payload) "." base64url(HMAC-SHA256(k, domain "." payload))
// with k = HMAC-SHA256(server secret, "holons-magic-link-v1"), so the token
// can never be confused with a session JWT signed by the same secret.
// Tokens are short-lived and single-use: the payload carries a random nonce
// the server burns through `SessionRevocationStore.consume`.
//
// The address is the custodial subject (`email:<normalized>`), so the same
// address always lands on the same key. Normalization is deliberately
// conservative (trim + lowercase) — dots and +tags are NOT stripped, because
// what they mean is provider-specific.

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
// Email is the notifications domain's seam: one EmailTransport for magic
// links, invites and notifications alike.
import type { EmailMessage, EmailTransport } from '../notifications/email.js';

export type { EmailMessage, EmailTransport };

const enc = new TextEncoder();
const dec = new TextDecoder();
const DOMAIN = 'holons-magic-link-v1';

/** Default link lifetime: 15 minutes. */
export const MAGIC_LINK_TTL_S = 15 * 60;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trim + lowercase; null when it is not a plausible address. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const e = raw.trim().toLowerCase();
  if (e.length > 254 || !EMAIL_RE.test(e)) return null;
  return e;
}

/** Domain part of a normalized address. */
export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1);
}

export interface MagicLinkPayload {
  v: 1;
  email: string;
  /** Unix seconds. */
  exp: number;
  nonce: string;
  /** Same-origin path to land on after sign-in. */
  rt?: string;
  /**
   * Requested from the native app: its challenge, b64url(sha256(verifier)).
   * Redeeming such a link never sets a browser session; it yields a sealed
   * handoff only that app can exchange (auth-server native.ts).
   */
  chal?: string;
}

/** A native app's challenge: b64url(sha256(verifier)), 43 characters. */
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function sign(secret: string, body: string): Uint8Array {
  const k = hmac(sha256, enc.encode(secret), enc.encode(DOMAIN));
  return hmac(sha256, k, enc.encode(`${DOMAIN}.${body}`));
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

function randomNonce(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return b64url(b);
}

/** Only same-origin relative paths ("/x", never "//x") are kept. */
export function safeReturnTo(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.length > 2048) return undefined;
  // Browsers read `\` as `/` and drop tabs and newlines, so `/\evil.com` and
  // `/\t/evil.com` resolve to another origin. Refuse both, then make sure
  // the path really stays on this origin.
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return undefined;
  try {
    if (new URL(raw, 'https://origin.invalid').origin !== 'https://origin.invalid') return undefined;
  } catch {
    return undefined;
  }
  return raw;
}

export function createMagicLinkToken(opts: {
  email: string;
  secret: string;
  now?: number;
  ttlS?: number;
  nonce?: string;
  returnTo?: string;
  /** The native app's challenge, when the app asked for the link. */
  nativeChallenge?: string;
}): string {
  if (!opts.secret) throw new Error('createMagicLinkToken: a secret is required');
  const email = normalizeEmail(opts.email);
  if (!email) throw new Error('createMagicLinkToken: invalid email');
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const payload: MagicLinkPayload = {
    v: 1,
    email,
    exp: now + (opts.ttlS ?? MAGIC_LINK_TTL_S),
    nonce: opts.nonce ?? randomNonce(),
  };
  const rt = safeReturnTo(opts.returnTo);
  if (rt) payload.rt = rt;
  if (opts.nativeChallenge !== undefined) {
    if (!CHALLENGE_RE.test(opts.nativeChallenge)) throw new Error('createMagicLinkToken: malformed native challenge');
    payload.chal = opts.nativeChallenge;
  }
  const body = b64url(enc.encode(JSON.stringify(payload)));
  return `${body}.${b64url(sign(opts.secret, body))}`;
}

export type MagicLinkVerdict =
  | { ok: true; payload: MagicLinkPayload }
  | { ok: false; reason: 'malformed' | 'bad-signature' | 'expired' };

/** Check signature + expiry. Single use is the caller's job (`store.consume(nonce)`). */
export function verifyMagicLinkToken(token: unknown, opts: { secret: string; now?: number }): MagicLinkVerdict {
  if (typeof token !== 'string' || token.length > 4096) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  let mac: Uint8Array;
  try {
    mac = fromB64url(parts[1]);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!opts.secret || !equalBytes(mac, sign(opts.secret, parts[0]))) return { ok: false, reason: 'bad-signature' };
  let payload: MagicLinkPayload;
  try {
    payload = JSON.parse(dec.decode(fromB64url(parts[0])));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (
    payload?.v !== 1 ||
    !normalizeEmail(payload.email) ||
    typeof payload.exp !== 'number' ||
    !payload.nonce ||
    (payload.chal !== undefined && !(typeof payload.chal === 'string' && CHALLENGE_RE.test(payload.chal)))
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (payload.exp <= now) return { ok: false, reason: 'expired' };
  return { ok: true, payload };
}

/** The path a native app's magic link lands on (a universal / app link). */
export const NATIVE_MAGIC_PATH = '/auth/app';

/**
 * Where an emailed link points: `<origin>/#magic=<token>` for the web, and
 * `<origin>/auth/app#magic=<token>` when the app asked — a path the app
 * claims (universal link / Android App Link), whose browser page offers
 * "Open in the app" when the link opens in a browser instead. The token
 * stays in the fragment either way.
 */
export function magicLinkUrl(origin: string, token: string, native = false): string {
  return `${origin.replace(/\/+$/, '')}${native ? NATIVE_MAGIC_PATH : '/'}#magic=${token}`;
}

/** The sign-in email. Plain text first; the HTML is the same words. */
export function magicLinkEmail(opts: { link: string; appName?: string; ttlS?: number }): Omit<EmailMessage, 'to'> {
  const app = opts.appName || 'Holons';
  const minutes = Math.round((opts.ttlS ?? MAGIC_LINK_TTL_S) / 60);
  const text =
    `Sign in to ${app}\n\n` +
    `Open this link to sign in. It works once and expires in ${minutes} minutes:\n\n` +
    `${opts.link}\n\n` +
    `If you did not ask to sign in, ignore this email — nobody can sign in without the link.`;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html =
    `<p>Open this link to sign in to ${esc(app)}. It works once and expires in ${minutes} minutes.</p>` +
    `<p><a href="${esc(opts.link)}">Sign in to ${esc(app)}</a></p>` +
    `<p>If you did not ask to sign in, ignore this email — nobody can sign in without the link.</p>`;
  return { subject: `Sign in to ${app}`, text, html };
}
