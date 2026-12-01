// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import {
  normalizeEmail,
  emailDomain,
  safeReturnTo,
  createMagicLinkToken,
  verifyMagicLinkToken,
  magicLinkEmail,
  magicLinkUrl,
  MAGIC_LINK_TTL_S,
  NATIVE_MAGIC_PATH,
} from './magic-link.js';

const SECRET = 'jwt-secret-for-tests-jwt-secret-for-tests';
const T = 1_800_000_000;

describe('normalizeEmail', () => {
  it('trims and lowercases, keeping dots and +tags', () => {
    expect(normalizeEmail('  Ada.Lovelace+ops@Example.COOP ')).toBe('ada.lovelace+ops@example.coop');
    expect(emailDomain('a@x.example.coop')).toBe('x.example.coop');
  });
  it('rejects non-addresses', () => {
    for (const bad of ['', 'nope', 'a@b', 'a b@c.de', 42, null, `${'x'.repeat(250)}@a.co`]) {
      expect(normalizeEmail(bad)).toBeNull();
    }
  });
});

describe('safeReturnTo', () => {
  it('keeps only same-origin relative paths', () => {
    expect(safeReturnTo('/holon/1?x=2')).toBe('/holon/1?x=2');
    expect(safeReturnTo('//evil.com')).toBeUndefined();
    expect(safeReturnTo('https://evil.com')).toBeUndefined();
    expect(safeReturnTo(undefined)).toBeUndefined();
  });

  it('refuses paths a browser resolves to another origin (backslash, tab, newline)', () => {
    // `new URL('/\\evil.com', origin)` is https://evil.com/ — an open redirect after sign-in.
    for (const p of ['/\\evil.com', '/\\/evil.com', '/\t/evil.com', '/\n/evil.com', '/\r/evil.com']) {
      expect(safeReturnTo(p)).toBeUndefined();
    }
    expect(safeReturnTo('/%5Cevil.com')).toBe('/%5Cevil.com');
  });
});

describe('magic link tokens', () => {
  it('round-trips the normalized address, nonce and return path', () => {
    const token = createMagicLinkToken({ email: 'A@B.co', secret: SECRET, now: T, nonce: 'n1', returnTo: '/h/1' });
    const v = verifyMagicLinkToken(token, { secret: SECRET, now: T + 1 });
    expect(v).toEqual({
      ok: true,
      payload: { v: 1, email: 'a@b.co', exp: T + MAGIC_LINK_TTL_S, nonce: 'n1', rt: '/h/1' },
    });
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });

  it('drops an unsafe return path', () => {
    const token = createMagicLinkToken({ email: 'a@b.co', secret: SECRET, now: T, returnTo: '//evil' });
    const v = verifyMagicLinkToken(token, { secret: SECRET, now: T });
    expect(v.ok && v.payload.rt).toBeFalsy();
  });

  it('expires', () => {
    const token = createMagicLinkToken({ email: 'a@b.co', secret: SECRET, now: T, ttlS: 60 });
    expect(verifyMagicLinkToken(token, { secret: SECRET, now: T + 60 })).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects another secret and any tampering', () => {
    const token = createMagicLinkToken({ email: 'a@b.co', secret: SECRET, now: T });
    expect(verifyMagicLinkToken(token, { secret: 'other', now: T })).toEqual({ ok: false, reason: 'bad-signature' });
    const [body, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ v: 1, email: 'boss@b.co', exp: T + 999, nonce: 'x' })).toString(
      'base64url',
    );
    expect(verifyMagicLinkToken(`${forged}.${mac}`, { secret: SECRET, now: T }).ok).toBe(false);
    expect(verifyMagicLinkToken(`${body}.`, { secret: SECRET, now: T })).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyMagicLinkToken('garbage', { secret: SECRET, now: T })).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyMagicLinkToken(42, { secret: SECRET, now: T })).toEqual({ ok: false, reason: 'malformed' });
  });

  it('generates a fresh nonce per token', () => {
    const a = verifyMagicLinkToken(createMagicLinkToken({ email: 'a@b.co', secret: SECRET, now: T }), {
      secret: SECRET,
      now: T,
    });
    const b = verifyMagicLinkToken(createMagicLinkToken({ email: 'a@b.co', secret: SECRET, now: T }), {
      secret: SECRET,
      now: T,
    });
    expect(a.ok && b.ok && a.payload.nonce !== b.payload.nonce).toBe(true);
  });

  it('refuses to mint without a secret or a valid address', () => {
    expect(() => createMagicLinkToken({ email: 'a@b.co', secret: '' })).toThrow();
    expect(() => createMagicLinkToken({ email: 'nope', secret: SECRET })).toThrow();
  });
});

describe('magicLinkEmail', () => {
  it('names the app, the expiry and the link, escaping HTML', () => {
    const m = magicLinkEmail({ link: 'https://x.co/auth/email?token=a"b', appName: 'Acme <Coop>', ttlS: 600 });
    expect(m.subject).toBe('Sign in to Acme <Coop>');
    expect(m.text).toContain('https://x.co/auth/email?token=a"b');
    expect(m.text).toContain('10 minutes');
    expect(m.html).toContain('Acme &lt;Coop&gt;');
    expect(m.html).toContain('token=a&quot;b');
  });
});

describe('native-app magic links', () => {
  const CHAL = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

  it('carries the app challenge through the signed token', () => {
    const token = createMagicLinkToken({ email: 'a@b.co', secret: SECRET, now: T, nativeChallenge: CHAL });
    const v = verifyMagicLinkToken(token, { secret: SECRET, now: T + 1 });
    expect(v.ok && v.payload.chal).toBe(CHAL);
  });
  it('web links carry none', () => {
    const v = verifyMagicLinkToken(createMagicLinkToken({ email: 'a@b.co', secret: SECRET, now: T }), { secret: SECRET, now: T });
    expect(v.ok && v.payload.chal).toBeUndefined();
  });
  it('refuses a malformed challenge', () => {
    expect(() => createMagicLinkToken({ email: 'a@b.co', secret: SECRET, nativeChallenge: 'short' })).toThrow();
  });
  it('the challenge cannot be stripped or swapped without breaking the signature', () => {
    const token = createMagicLinkToken({ email: 'a@b.co', secret: SECRET, now: T, nativeChallenge: CHAL });
    const [body, mac] = token.split('.');
    const json = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
    delete json.chal;
    const stripped = btoa(JSON.stringify(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(verifyMagicLinkToken(`${stripped}.${mac}`, { secret: SECRET, now: T }).ok).toBe(false);
  });
  it('points the app link at the path the app claims, token in the fragment', () => {
    expect(magicLinkUrl('https://dash.example.org/', 'tok', true)).toBe(`https://dash.example.org${NATIVE_MAGIC_PATH}#magic=tok`);
    expect(magicLinkUrl('https://dash.example.org', 'tok')).toBe('https://dash.example.org/#magic=tok');
  });
});
