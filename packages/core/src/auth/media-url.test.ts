// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import {
  MEDIA_GRANT_TTL_S,
  MEDIA_GRANT_WINDOW_S,
  mediaGrantLive,
  mediaSubjectTag,
  mintMediaGrant,
  signMediaUrl,
  verifyMediaUrl,
} from './media-url.js';

const SECRET = 'jwt-secret-for-tests-jwt-secret-for-tests';
const T = 1_800_000_000;
const DEPLOY = 'https://dashboard.example.org';

const grant = (subject = 'email:ada@example.coop', now = T) => mintMediaGrant({ secret: SECRET, subject, now });
const check = (url: string, now = T + 10, secret = SECRET) => verifyMediaUrl(new URL(url, DEPLOY), { secret, now });

describe('mintMediaGrant', () => {
  it('expires within the TTL, on a window boundary, at least a window ahead', () => {
    for (const now of [T, T + 1, T + 899, T + 1799]) {
      const g = grant(undefined, now);
      expect(g.exp % MEDIA_GRANT_WINDOW_S).toBe(0);
      expect(g.exp - now).toBeLessThanOrEqual(MEDIA_GRANT_TTL_S);
      expect(g.exp - now).toBeGreaterThanOrEqual(MEDIA_GRANT_WINDOW_S);
    }
  });
  it('is the same grant within a window (stable URLs, warm cache)', () => {
    const base = Math.ceil(T / MEDIA_GRANT_WINDOW_S) * MEDIA_GRANT_WINDOW_S;
    expect(grant(undefined, base + 5)).toEqual(grant(undefined, base + 600));
  });
  it('never carries the subject itself', () => {
    const g = grant('email:ada@example.coop');
    expect(JSON.stringify(g)).not.toContain('ada');
    expect(g.sub).toBe(mediaSubjectTag('email:ada@example.coop'));
    expect(grant('email:bob@example.coop').sub).not.toBe(g.sub);
  });
  it('needs a secret and a subject', () => {
    expect(() => mintMediaGrant({ secret: '', subject: 'x' })).toThrow();
    expect(() => mintMediaGrant({ secret: SECRET, subject: '' })).toThrow();
  });
});

describe('signMediaUrl / verifyMediaUrl', () => {
  it('round-trips an avatar and an image, relative or absolute', () => {
    const g = grant();
    const rel = signMediaUrl('/api/avatar?user_id=123', g, T);
    expect(rel.startsWith('/api/avatar?user_id=123&mx=')).toBe(true);
    expect(check(rel)).toBe(true);
    const abs = signMediaUrl(`${DEPLOY}/api/image?file_id=AgACAgQAAxkBAAI`, g, T);
    expect(abs.startsWith(`${DEPLOY}/api/image?`)).toBe(true);
    expect(check(abs)).toBe(true);
  });
  it('leaves non-media URLs, URLs without a picture id and missing grants alone', () => {
    const g = grant();
    expect(signMediaUrl('/api/ai/breakdown?x=1', g, T)).toBe('/api/ai/breakdown?x=1');
    expect(signMediaUrl('/api/avatar', g, T)).toBe('/api/avatar');
    expect(signMediaUrl('/api/avatar?user_id=1', null, T)).toBe('/api/avatar?user_id=1');
    expect(signMediaUrl('/api/avatar?user_id=1', g, g.exp)).toBe('/api/avatar?user_id=1');
  });
  it('re-signing replaces an old signature', () => {
    const g = grant();
    const once = signMediaUrl('/api/avatar?user_id=1', g, T);
    const later = grant(undefined, T + 3 * MEDIA_GRANT_WINDOW_S);
    const twice = signMediaUrl(once, later, T + 3 * MEDIA_GRANT_WINDOW_S);
    expect(new URL(twice, DEPLOY).searchParams.getAll('mg')).toHaveLength(1);
    expect(check(twice, T + 3 * MEDIA_GRANT_WINDOW_S + 1)).toBe(true);
  });
  it('a signature names one picture on one route', () => {
    const signed = new URL(signMediaUrl('/api/avatar?user_id=123', grant(), T), DEPLOY);
    const other = new URL(signed);
    other.searchParams.set('user_id', '124');
    expect(check(other.href)).toBe(false);
    const route = new URL(signed);
    route.pathname = '/api/image';
    route.searchParams.set('file_id', '123');
    expect(check(route.href)).toBe(false);
    const ai = new URL(signed);
    ai.pathname = '/api/ai';
    expect(check(ai.href)).toBe(false);
  });
  it('refuses expired, too-far-ahead, forged and wrong-secret URLs', () => {
    const g = grant();
    const url = signMediaUrl('/api/avatar?user_id=123', g, T);
    expect(check(url, g.exp)).toBe(false);
    expect(check(url, T, 'another-secret-another-secret-another')).toBe(false);
    const far = { ...g, exp: T + MEDIA_GRANT_TTL_S + 3600 };
    expect(check(signMediaUrl('/api/avatar?user_id=123', far, T))).toBe(false);
    const tampered = new URL(url, DEPLOY);
    tampered.searchParams.set('mx', String(g.exp + MEDIA_GRANT_WINDOW_S));
    expect(check(tampered.href)).toBe(false);
    const swapped = new URL(url, DEPLOY);
    swapped.searchParams.set('ms', grant('email:eve@example.coop').sub);
    expect(check(swapped.href)).toBe(false);
    expect(check('/api/avatar?user_id=123')).toBe(false);
    expect(check('/api/avatar?user_id=123&mx=abc&ms=x&mg=y')).toBe(false);
  });
  it('a grant key cannot be forged from another subject', () => {
    const eve = grant('email:eve@example.coop');
    const forged = { ...eve, sub: grant().sub };
    expect(check(signMediaUrl('/api/avatar?user_id=1', forged, T))).toBe(false);
  });
});

describe('mediaGrantLive', () => {
  it('wants a well-formed grant with more than a minute left', () => {
    const g = grant();
    expect(mediaGrantLive(g, T)).toBe(true);
    expect(mediaGrantLive(g, g.exp - 30)).toBe(false);
    expect(mediaGrantLive(null, T)).toBe(false);
    expect(mediaGrantLive({ ...g, sub: 'bad' }, T)).toBe(false);
  });
});
