// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Signed media URLs: how an <img> in the native app reaches a media route
// (/api/image, /api/avatar) that the Business edition keeps behind a
// session. An <img> cannot send the app's bearer token and the webview drops
// the deploy's cookie, so the URL itself carries a short-lived proof:
//
//   server: grant = { sub, exp, key }   (GET /api/auth/media-grant, bearer)
//           sub = tag(session subject)  (hashes it: no email in a URL)
//           key = HMAC(HMAC(secret, DOMAIN), "grant\n" sub "\n" exp)
//   app:    sig = HMAC(key, DOMAIN "\n" path "\n" id "\n" sub "\n" exp)
//           <img src="/api/avatar?user_id=7&mx=<exp>&ms=<sub>&mg=<sig>">
//   server: re-derives key from (sub, exp), checks sig, exp and the route
//
// What it is NOT: the session token never appears in a URL; the grant key
// opens the two media routes and nothing else (its own HMAC domain, checked
// route by route); a signature names one picture, so a leaked URL shows that
// picture until `exp` and no other. Grants expire within MEDIA_GRANT_TTL_S;
// their expiry is rounded to a window so the same picture keeps the same
// URL (and the cache) for a while. A revoked session's grant runs out on
// its own — that bound is the TTL.
//
// Browser-safe (@noble/hashes): the app signs, the server mints and checks.

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';

const enc = new TextEncoder();
const DOMAIN = 'holons-media-url-v1';

/** The media routes a grant opens, and the query parameter naming the picture. */
export const MEDIA_ROUTES: Readonly<Record<string, string>> = Object.freeze({
  '/api/image': 'file_id',
  '/api/avatar': 'user_id',
});

/** Query parameters a signed URL appends. */
export const MEDIA_PARAMS = Object.freeze({ exp: 'mx', sub: 'ms', sig: 'mg' });

/** How far ahead a grant may expire, seconds (an hour and a half at most). */
export const MEDIA_GRANT_TTL_S = 90 * 60;
/** Expiries are rounded up to this window, so URLs stay stable within it. */
export const MEDIA_GRANT_WINDOW_S = 30 * 60;

/** What the app holds to sign media URLs. `key` is base64url. */
export interface MediaGrant {
  sub: string;
  exp: number;
  key: string;
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
}

function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const SUB_RE = /^[A-Za-z0-9_-]{22}$/;
const SIG_RE = /^[A-Za-z0-9_-]{43}$/;

/** The session subject as it appears in a URL: a 128-bit tag, never the subject. */
export function mediaSubjectTag(subject: string): string {
  return b64url(sha256(enc.encode(`${DOMAIN}:sub:${subject}`))).slice(0, 22);
}

function grantKey(secret: string, sub: string, exp: number): Uint8Array {
  const root = hmac(sha256, enc.encode(secret), enc.encode(DOMAIN));
  return hmac(sha256, root, enc.encode(`grant\n${sub}\n${exp}`));
}

/** Server: a grant for a verified session's subject. */
export function mintMediaGrant(opts: { secret: string; subject: string; now?: number }): MediaGrant {
  if (!opts.secret) throw new Error('mintMediaGrant: a secret is required');
  if (!opts.subject) throw new Error('mintMediaGrant: a subject is required');
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  // Latest window end that stays within the TTL (and at least a window away).
  const exp = Math.floor((now + MEDIA_GRANT_TTL_S) / MEDIA_GRANT_WINDOW_S) * MEDIA_GRANT_WINDOW_S;
  const sub = mediaSubjectTag(opts.subject);
  return { sub, exp, key: b64url(grantKey(opts.secret, sub, exp)) };
}

function signature(key: Uint8Array, path: string, id: string, sub: string, exp: number): string {
  return b64url(hmac(sha256, key, enc.encode(`${DOMAIN}\n${path}\n${id}\n${sub}\n${exp}`)));
}

/** Whether a grant is usable at `now` (with a minute's margin for the request). */
export function mediaGrantLive(grant: MediaGrant | null | undefined, now = Math.floor(Date.now() / 1000)): grant is MediaGrant {
  return !!grant && typeof grant.key === 'string' && SUB_RE.test(grant.sub) && grant.exp - 60 > now;
}

const BASE = 'https://media.invalid';

/**
 * App: sign a media URL (relative "/api/avatar?user_id=7" or absolute on the
 * deploy). Anything that is not a media route, has no picture id, or comes
 * without a live grant is returned unchanged.
 */
export function signMediaUrl(url: string, grant: MediaGrant | null | undefined, now?: number): string {
  if (!mediaGrantLive(grant, now)) return url;
  let u: URL;
  try {
    u = new URL(url, BASE);
  } catch {
    return url;
  }
  const param = MEDIA_ROUTES[u.pathname];
  const id = param ? u.searchParams.get(param) : null;
  if (!id) return url;
  for (const p of Object.values(MEDIA_PARAMS)) u.searchParams.delete(p);
  const sig = signature(fromB64url(grant.key), u.pathname, id, grant.sub, grant.exp);
  u.searchParams.set(MEDIA_PARAMS.exp, String(grant.exp));
  u.searchParams.set(MEDIA_PARAMS.sub, grant.sub);
  u.searchParams.set(MEDIA_PARAMS.sig, sig);
  return u.origin === BASE ? u.pathname + u.search + u.hash : u.href;
}

/**
 * Server: whether a request URL carries a valid media signature — on a media
 * route, for the picture it names, unexpired, and no further ahead than a
 * grant can reach.
 */
export function verifyMediaUrl(url: URL, opts: { secret: string; now?: number }): boolean {
  if (!opts.secret) return false;
  const param = MEDIA_ROUTES[url.pathname];
  const id = param ? url.searchParams.get(param) : null;
  if (!id) return false;
  const q = url.searchParams;
  const expRaw = q.get(MEDIA_PARAMS.exp) ?? '';
  const sub = q.get(MEDIA_PARAMS.sub) ?? '';
  const sig = q.get(MEDIA_PARAMS.sig) ?? '';
  if (!/^\d{1,12}$/.test(expRaw) || !SUB_RE.test(sub) || !SIG_RE.test(sig)) return false;
  const exp = Number(expRaw);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (exp <= now || exp > now + MEDIA_GRANT_TTL_S) return false;
  return equal(sig, signature(grantKey(opts.secret, sub, exp), url.pathname, id, sub, exp));
}
