// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import {
  LINK_CODE_TTL_MS,
  canIssueLinkCode,
  generateLinkCode,
  isLinkCodeRecord,
  issueLinkCode,
  linkCodeId,
  looksLikeLinkCode,
  makeChatBinding,
  markLinkCodeUsed,
  normalizeLinkCode,
  redeemLinkCode,
} from './index.js';

const wa = makeChatBinding({ provider: 'whatsapp', chatId: '123@g.us', holonId: 'h1', mode: 'created', now: 1 });
const SECRET = 'server-secret';
const fixed = (n: number) => Uint8Array.from({ length: n }, (_, i) => i * 7);

describe('link codes', () => {
  it('generates readable codes without ambiguous characters', () => {
    const code = generateLinkCode(fixed);
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(code).not.toMatch(/[01OIL]/);
    expect(generateLinkCode()).not.toBe(generateLinkCode());
  });

  it('normalises what people type', () => {
    expect(normalizeLinkCode('k7qm 3xra')).toBe('K7QM-3XRA');
    expect(normalizeLinkCode('K7QM-3XRA')).toBe('K7QM-3XRA');
    expect(normalizeLinkCode('K7QM-3XR')).toBeNull();
    expect(normalizeLinkCode('K0QM-3XRA')).toBeNull();
    expect(looksLikeLinkCode('k7qm-3xra')).toBe(true);
    expect(looksLikeLinkCode('my-holon-id')).toBe(false);
  });

  it('stores only a keyed hash of the code', () => {
    const { code, record } = issueLinkCode({ binding: wa, issuedBy: 'pk', secret: SECRET, now: 1000, random: fixed });
    expect(record.id).toBe(linkCodeId(code, SECRET));
    expect(record.id).not.toContain(code);
    expect(linkCodeId(code, 'other')).not.toBe(record.id);
    expect(linkCodeId(code.toLowerCase(), SECRET)).toBe(record.id);
    expect(record).toMatchObject({ holonId: 'h1', sourceBindingId: wa.id, sourceProvider: 'whatsapp', expiresAt: 1000 + LINK_CODE_TTL_MS });
    expect(isLinkCodeRecord(record)).toBe(true);
    expect(() => linkCodeId(code, '')).toThrow();
  });

  it('is issued by a group admin who is a holon admin, or an operator', () => {
    const base = { binding: wa, actorIsChatAdmin: true, actorHolonRole: 'admin' as const, actorIsOperator: false };
    expect(canIssueLinkCode(base)).toEqual({ ok: true });
    expect(canIssueLinkCode({ ...base, binding: null })).toEqual({ ok: false, refused: 'not-bound' });
    expect(canIssueLinkCode({ ...base, actorIsChatAdmin: false })).toEqual({ ok: false, refused: 'not-chat-admin' });
    expect(canIssueLinkCode({ ...base, actorHolonRole: 'member' })).toEqual({ ok: false, refused: 'not-holon-admin' });
    expect(canIssueLinkCode({ ...base, actorIsChatAdmin: false, actorHolonRole: null, actorIsOperator: true })).toEqual({ ok: true });
  });

  describe('redeeming on the other app', () => {
    const { record } = issueLinkCode({ binding: wa, issuedBy: 'pk', secret: SECRET, now: 1000 });
    const base = { record, provider: 'signal', chatId: 'grp', current: null, actorIsChatAdmin: true, actorIsOperator: false, now: 2000 };

    it('binds a group admin of the other group to the same holon', () => {
      expect(redeemLinkCode(base)).toEqual({ ok: true, holonId: 'h1' });
    });

    it('refuses unknown, expired and used codes', () => {
      expect(redeemLinkCode({ ...base, record: null })).toEqual({ ok: false, refused: 'unknown-code' });
      expect(redeemLinkCode({ ...base, now: record.expiresAt })).toEqual({ ok: false, refused: 'expired' });
      expect(redeemLinkCode({ ...base, record: markLinkCodeUsed(record, 'x', 1500) })).toEqual({ ok: false, refused: 'used' });
    });

    it('refuses the group it was issued in, and non-admins', () => {
      expect(redeemLinkCode({ ...base, provider: 'whatsapp', chatId: '123@g.us' })).toEqual({ ok: false, refused: 'same-chat' });
      expect(redeemLinkCode({ ...base, actorIsChatAdmin: false })).toEqual({ ok: false, refused: 'not-chat-admin' });
    });

    it('never silently moves a group bound to another holon', () => {
      const other = makeChatBinding({ provider: 'signal', chatId: 'grp', holonId: 'h2', mode: 'created' });
      expect(redeemLinkCode({ ...base, current: other })).toEqual({ ok: false, refused: 'bound-elsewhere' });
      expect(redeemLinkCode({ ...base, current: other, actorIsOperator: true })).toEqual({ ok: true, holonId: 'h1' });
      const same = makeChatBinding({ provider: 'signal', chatId: 'grp', holonId: 'h1', mode: 'linked' });
      expect(redeemLinkCode({ ...base, current: same })).toEqual({ ok: false, refused: 'already-bound' });
    });
  });
});
