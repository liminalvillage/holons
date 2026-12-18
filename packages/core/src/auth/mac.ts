// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The pieces every HMAC token in core/auth is made of (magic links, chat
// sign-in tickets, media URLs): base64url, a constant-time compare, and a
// MAC under a key bound to the token's domain. One copy, so an encoding or
// timing fix lands everywhere at once. Wire formats are the callers'.

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';

const enc = new TextEncoder();

/** A native app's challenge: b64url(sha256(verifier)), 43 characters. */
export const NATIVE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

/** Unpadded base64url. */
export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Bytes of unpadded base64url; throws on characters `atob` refuses. */
export function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
}

/** Constant-time equality of two byte strings (or two ASCII strings). */
export function timingSafeEqual(a: Uint8Array | string, b: Uint8Array | string): boolean {
  if (a.length !== b.length) return false;
  const at = (x: Uint8Array | string, i: number) => (typeof x === 'string' ? x.charCodeAt(i) : x[i]);
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= at(a, i) ^ at(b, i);
  return d === 0;
}

/** The key a token domain signs with: HMAC(secret, domain). */
export function domainKey(secret: string, domain: string): Uint8Array {
  return hmac(sha256, enc.encode(secret), enc.encode(domain));
}

/** HMAC of `<domain>.<body>` under the domain's key: the MAC of a `<body>.<mac>` token. */
export function domainMac(secret: string, domain: string, body: string): Uint8Array {
  return hmac(sha256, domainKey(secret, domain), enc.encode(`${domain}.${body}`));
}
