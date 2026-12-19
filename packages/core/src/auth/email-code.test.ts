// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import {
  EMAIL_CODE_TTL_S,
  emailCodeEmail,
  emailCodeLanguage,
  emailCodeMatches,
  newEmailCode,
  normalizeEmailCode,
  startEmailCode,
  verifyEmailCodeTicket,
} from './email-code.js';

const SECRET = 'server-secret-for-tests';
const NOW = 1_800_000_000;

describe('email code', () => {
  it('a ticket verifies and its code matches — only its own code', () => {
    const { code, ticket, email, expiresAt } = startEmailCode({ email: ' Ann@Example.org ', secret: SECRET, now: NOW });
    expect(code).toMatch(/^\d{6}$/);
    expect(email).toBe('ann@example.org');
    expect(expiresAt).toBe(NOW + EMAIL_CODE_TTL_S);
    const v = verifyEmailCodeTicket(ticket, { secret: SECRET, now: NOW + 1 });
    if (!v.ok) throw new Error(v.reason);
    expect(v.ticket.email).toBe('ann@example.org');
    expect(emailCodeMatches(v.ticket, code, SECRET)).toBe(true);
    // typed the way people copy it
    expect(emailCodeMatches(v.ticket, `${code.slice(0, 3)} ${code.slice(3)}`, SECRET)).toBe(true);
    const wrong = code === '000000' ? '000001' : '000000';
    expect(emailCodeMatches(v.ticket, wrong, SECRET)).toBe(false);
    expect(emailCodeMatches(v.ticket, '', SECRET)).toBe(false);
    expect(emailCodeMatches(v.ticket, code, 'another-secret')).toBe(false);
  });

  it('the ticket does not give its code away', () => {
    const { code, ticket } = startEmailCode({ email: 'ann@example.org', secret: SECRET, now: NOW });
    const body = atob(ticket.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'));
    expect(body).not.toContain(code);
    expect(JSON.parse(body)).not.toHaveProperty('code');
  });

  it('a code for one ticket does not open another for the same address', () => {
    const a = startEmailCode({ email: 'ann@example.org', secret: SECRET, now: NOW });
    const b = startEmailCode({ email: 'ann@example.org', secret: SECRET, now: NOW });
    const vb = verifyEmailCodeTicket(b.ticket, { secret: SECRET, now: NOW });
    if (!vb.ok) throw new Error(vb.reason);
    if (a.code !== b.code) expect(emailCodeMatches(vb.ticket, a.code, SECRET)).toBe(false);
    expect(a.ticket).not.toBe(b.ticket);
  });

  it('expires, and refuses a ticket that was changed or signed by someone else', () => {
    const { ticket } = startEmailCode({ email: 'ann@example.org', secret: SECRET, now: NOW });
    expect(verifyEmailCodeTicket(ticket, { secret: SECRET, now: NOW + EMAIL_CODE_TTL_S })).toEqual({ ok: false, reason: 'expired' });
    expect(verifyEmailCodeTicket(ticket, { secret: 'other', now: NOW })).toEqual({ ok: false, reason: 'bad-signature' });
    // The address swapped for another: the signature no longer holds.
    const [body, mac] = ticket.split('.');
    const forged = btoa(atob(body.replace(/-/g, '+').replace(/_/g, '/')).replace('ann@', 'eve@')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(verifyEmailCodeTicket(`${forged}.${mac}`, { secret: SECRET, now: NOW })).toEqual({ ok: false, reason: 'bad-signature' });
    for (const junk of [undefined, '', 'a.b.c', 'only-one-part', 'x'.repeat(3000)]) {
      expect(verifyEmailCodeTicket(junk, { secret: SECRET, now: NOW }).ok).toBe(false);
    }
  });

  it('refuses to start without a secret or a real address', () => {
    expect(() => startEmailCode({ email: 'ann@example.org', secret: '' })).toThrow(/secret/);
    expect(() => startEmailCode({ email: 'not an address', secret: SECRET })).toThrow(/invalid email/);
  });

  it('draws six digits evenly from whatever bytes it is given', () => {
    // Bytes at 250 and above are thrown away, so 0–9 stay equally likely.
    const bytes = [255, 250, 7, 13, 249, 0, 251, 42, 99, 100];
    let i = 0;
    const random = (n: number) => Uint8Array.from({ length: n }, () => bytes[i++ % bytes.length]);
    expect(newEmailCode(random)).toBe('739029');
    expect(normalizeEmailCode('123-456')).toBe('123456');
    expect(normalizeEmailCode('12345')).toBeNull();
    expect(normalizeEmailCode('1234567')).toBeNull();
    expect(normalizeEmailCode('12345a')).toBeNull();
    expect(normalizeEmailCode(123456)).toBeNull();
  });

  it('writes the email in the person\'s language, with the code first and no link', () => {
    const en = emailCodeEmail({ code: '123456', appName: 'KronOS' });
    expect(en.subject).toBe('123456 is your KronOS sign-in code');
    expect(en.text).toContain('123 456');
    expect(en.text).toContain('10 minutes');
    expect(en.text + en.html).not.toMatch(/https?:\/\//);
    expect(emailCodeEmail({ code: '123456', lang: 'it' }).subject).toContain('codice di accesso');
    expect(emailCodeEmail({ code: '123456', lang: 'es' }).subject).toContain('código de acceso');
    expect(emailCodeEmail({ code: '123456', appName: '<b>x</b>' }).html).not.toContain('<b>x</b>');
    expect(emailCodeLanguage('it-IT,it;q=0.9')).toBe('it');
    expect(emailCodeLanguage('es')).toBe('es');
    expect(emailCodeLanguage('de-DE')).toBe('en');
    expect(emailCodeLanguage(undefined)).toBe('en');
  });
});
