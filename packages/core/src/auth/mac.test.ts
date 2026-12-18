// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { NATIVE_CHALLENGE_RE, b64url, domainMac, fromB64url, timingSafeEqual } from './mac.js';

const enc = new TextEncoder();

describe('mac', () => {
  it('round-trips unpadded base64url', () => {
    const bytes = Uint8Array.from({ length: 33 }, (_, i) => (i * 37) & 255);
    const s = b64url(bytes);
    expect(s).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(fromB64url(s)).toEqual(bytes);
  });

  it('compares bytes and strings by value only', () => {
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
  });

  it('keeps the token MAC the callers have always written', () => {
    // HMAC(HMAC(secret, domain), `${domain}.${body}`): the frozen wire format.
    const k = hmac(sha256, enc.encode('s3cret'), enc.encode('holons-magic-link-v1'));
    const want = hmac(sha256, k, enc.encode('holons-magic-link-v1.body'));
    expect(domainMac('s3cret', 'holons-magic-link-v1', 'body')).toEqual(want);
  });

  it('accepts a 43-character native challenge only', () => {
    expect(NATIVE_CHALLENGE_RE.test('a'.repeat(43))).toBe(true);
    expect(NATIVE_CHALLENGE_RE.test('a'.repeat(42))).toBe(false);
  });
});
