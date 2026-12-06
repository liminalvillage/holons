// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect, vi } from 'vitest';
import { getLinkedKeys, unlinkUserKey, type UserDB } from '../users/index.js';
import {
  LINK_CODES_LENS,
  LINK_CODES_NAMESPACE,
  LINK_CODE_TTL_MS,
  PERSON_BINDINGS_LENS,
  canIssueLinkCode,
  findLinkCode,
  generateLinkCode,
  isLinkCodeRecord,
  issueLinkCode,
  linkCodeId,
  looksLikeLinkCode,
  makeChatBinding,
  normalizeLinkCode,
  personOfAccount,
  planHolonLink,
  redeemHolonLink,
  storeLinkCode,
  type ChatBinding,
  type LinkPresence,
} from './index.js';

const wa = makeChatBinding({ provider: 'whatsapp', chatId: '123@g.us', holonId: 'h1', mode: 'created', now: 1 });
const SECRET = 'server-secret';
const fixed = (n: number) => Uint8Array.from({ length: n }, (_, i) => i * 7);
const WA_PK = 'c'.repeat(64);
const SIG_PK = 'd'.repeat(64);
const TG_PK = 'e'.repeat(64);
const TG_ID = '42';
const T0 = 1_800_000_000_000;

function fakeDb(): UserDB & { data: Map<string, Map<string, any>> } {
  const data = new Map<string, Map<string, any>>();
  const lens = (h: string, l: string) => {
    const k = `${h}/${l}`;
    if (!data.has(k)) data.set(k, new Map());
    return data.get(k)!;
  };
  return {
    data,
    async get(h, l, key) {
      return lens(h, l).get(String(key)) ?? null;
    },
    async put(h, l, v: any) {
      lens(h, l).set(String(v.id), v);
      return true;
    },
    async delete(h, l, key) {
      return lens(h, l).delete(String(key));
    },
    async getAll(h, l) {
      return [...lens(h, l).values()];
    },
  };
}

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

  it('stores only a keyed hash of the code, one domain for both scopes', () => {
    const { code, record } = issueLinkCode({ scope: 'group', binding: wa, issuedBy: 'pk', secret: SECRET, now: 1000, random: fixed });
    expect(record.id).toBe(linkCodeId(code, SECRET));
    expect(record.id).not.toContain(code);
    expect(linkCodeId(code, 'other')).not.toBe(record.id);
    expect(linkCodeId(code.toLowerCase(), SECRET)).toBe(record.id);
    expect(record).toMatchObject({
      scope: 'group',
      holonId: 'h1',
      sourceBindingId: wa.id,
      sourceProvider: 'whatsapp',
      expiresAt: 1000 + LINK_CODE_TTL_MS,
    });
    expect(isLinkCodeRecord(record)).toBe(true);
    expect(() => linkCodeId(code, '')).toThrow();
    const person = issueLinkCode({ scope: 'person', provider: 'WhatsApp', key: WA_PK, secret: SECRET, now: 1000, random: fixed });
    expect(person.record.id).toBe(record.id);
    expect(person.record).toMatchObject({ scope: 'person', sourceProvider: 'whatsapp', holonId: WA_PK, issuedBy: WA_PK });
  });

  it('a person record names the personal holon and holds only opaque ids', () => {
    const { code, record } = issueLinkCode({ scope: 'person', provider: 'telegram', key: TG_PK, personalHolon: TG_ID, secret: SECRET });
    expect(record).toMatchObject({ holonId: TG_ID, issuedBy: TG_PK });
    expect(JSON.stringify(record)).not.toContain(code);
    expect(JSON.stringify(record)).not.toMatch(/@lid|@s\.whatsapp|\+39/);
    expect(() => issueLinkCode({ scope: 'person', provider: 'whatsapp', key: '+39 333 1234567', secret: SECRET })).toThrow();
    expect(() => issueLinkCode({ scope: 'person', provider: '', key: WA_PK, secret: SECRET })).toThrow();
    expect(() => issueLinkCode({ scope: 'person', provider: 'whatsapp', key: WA_PK, secret: '' })).toThrow();
    // a record without a scope is not one
    const { scope: _s, ...noScope } = record;
    expect(isLinkCodeRecord(noScope)).toBe(false);
  });

  it('a Telegram group issues for its own chat id', () => {
    const { record } = issueLinkCode({
      scope: 'group',
      binding: { provider: 'telegram', chatId: '-1001234', holonId: '-1001234' },
      issuedBy: TG_PK,
      secret: SECRET,
    });
    expect(record).toMatchObject({ holonId: '-1001234', sourceBindingId: 'telegram:-1001234' });
  });

  it('is issued by a group admin who is a holon admin, or an operator', () => {
    const base = { binding: wa, actorIsChatAdmin: true, actorHolonRole: 'admin' as const, actorIsOperator: false };
    expect(canIssueLinkCode(base)).toEqual({ ok: true });
    expect(canIssueLinkCode({ ...base, binding: null })).toEqual({ ok: false, refused: 'not-bound' });
    expect(canIssueLinkCode({ ...base, actorIsChatAdmin: false })).toEqual({ ok: false, refused: 'not-chat-admin' });
    expect(canIssueLinkCode({ ...base, actorHolonRole: 'member' })).toEqual({ ok: false, refused: 'not-holon-admin' });
    expect(canIssueLinkCode({ ...base, actorIsChatAdmin: false, actorHolonRole: null, actorIsOperator: true })).toEqual({ ok: true });
  });
});

describe('planHolonLink — group codes', () => {
  const { record } = issueLinkCode({ scope: 'group', binding: wa, issuedBy: 'pk', secret: SECRET, now: 1000 });
  const presence = (over: Partial<Extract<LinkPresence, { scope: 'group' }>> = {}): LinkPresence => ({
    scope: 'group',
    provider: 'signal',
    chatId: 'grp',
    actorKey: 'cy',
    actorIsChatAdmin: true,
    actorIsOperator: false,
    current: null,
    ...over,
  });
  const plan = (p: LinkPresence, r: typeof record | null = record, now = 2000) => planHolonLink({ record: r, presence: p, now });

  it('binds a group admin of the other group to the same holon', () => {
    expect(plan(presence())).toMatchObject({ ok: true, holonId: 'h1', binding: { id: 'signal:grp', holonId: 'h1', mode: 'linked', boundBy: 'cy' } });
  });

  it('refuses unknown, expired and used codes', () => {
    expect(plan(presence(), null)).toEqual({ ok: false, refused: 'unknown-code' });
    expect(plan(presence(), record, record.expiresAt)).toEqual({ ok: false, refused: 'expired' });
    expect(plan(presence(), { ...record, usedAt: 1500 })).toEqual({ ok: false, refused: 'used' });
  });

  it('refuses the group it was issued in, and non-admins', () => {
    expect(plan(presence({ provider: 'whatsapp', chatId: '123@g.us' }))).toEqual({ ok: false, refused: 'same-chat' });
    expect(plan(presence({ actorIsChatAdmin: false }))).toEqual({ ok: false, refused: 'not-chat-admin' });
  });

  it('never silently moves a group bound to another holon', () => {
    expect(plan(presence({ current: { holonId: 'h2' } }))).toEqual({ ok: false, refused: 'bound-elsewhere' });
    expect(plan(presence({ current: { holonId: 'h2' }, actorIsOperator: true }))).toMatchObject({ ok: true, holonId: 'h1' });
    expect(plan(presence({ current: { holonId: 'h1' } }))).toEqual({ ok: false, refused: 'already-bound' });
  });

  it('a person code is the wrong scope in a group, and the other way round', () => {
    const person = issueLinkCode({ scope: 'person', provider: 'telegram', key: TG_PK, personalHolon: TG_ID, secret: SECRET, now: 1000 });
    expect(plan(presence(), person.record)).toEqual({ ok: false, refused: 'wrong-scope' });
    expect(plan({ scope: 'person', account: { provider: 'whatsapp', key: WA_PK } })).toEqual({ ok: false, refused: 'wrong-scope' });
  });
});

describe('planHolonLink — person codes', () => {
  const fromTelegram = issueLinkCode({ scope: 'person', provider: 'telegram', key: TG_PK, personalHolon: TG_ID, secret: SECRET, now: 1000 }).record;
  const fromWhatsApp = issueLinkCode({ scope: 'person', provider: 'whatsapp', key: WA_PK, secret: SECRET, now: 1000 }).record;
  const plan = (record: typeof fromTelegram, account: { provider: string; key: string; personalHolon?: string }) =>
    planHolonLink({ record, presence: { scope: 'person', account }, now: 2000 });

  it('works in both directions: the Telegram side is the person, the other key joins it', () => {
    const a = plan(fromTelegram, { provider: 'whatsapp', key: WA_PK });
    const b = plan(fromWhatsApp, { provider: 'telegram', key: TG_PK, personalHolon: TG_ID });
    for (const r of [a, b]) {
      expect(r).toMatchObject({
        ok: true,
        holonId: TG_ID,
        keys: [WA_PK],
        person: { telegramId: TG_ID, key: WA_PK, surface: 'whatsapp' },
        // the account is bound by its key — never its phone number or LID
        binding: { id: `whatsapp:${WA_PK}`, provider: 'whatsapp', chatId: WA_PK, holonId: TG_ID, mode: 'linked' },
      });
    }
  });

  it('refuses the same account, two Telegram persons and two non-Telegram accounts', () => {
    expect(plan(fromWhatsApp, { provider: 'whatsapp', key: WA_PK })).toEqual({ ok: false, refused: 'same-account' });
    expect(plan(fromTelegram, { provider: 'telegram', key: 'f'.repeat(64), personalHolon: TG_ID })).toEqual({ ok: false, refused: 'same-account' });
    expect(plan(fromTelegram, { provider: 'telegram', key: 'f'.repeat(64), personalHolon: '43' })).toEqual({ ok: false, refused: 'both-telegram' });
    expect(plan(fromWhatsApp, { provider: 'signal', key: SIG_PK })).toEqual({ ok: false, refused: 'no-telegram-side' });
    expect(plan(fromWhatsApp, { provider: 'telegram', key: 'nope' })).toEqual({ ok: false, refused: 'same-account' });
  });
});

describe('redeemHolonLink — the one redemption', () => {
  function ports(seatResult?: (b: ChatBinding, keys: string[]) => string[]) {
    const bound: ChatBinding[] = [];
    const seats: Array<{ holonId: string; keys: string[] }> = [];
    return {
      bound,
      seats,
      bind: vi.fn(async (b: ChatBinding) => void bound.push(b)),
      seat: vi.fn(async (b: ChatBinding, keys: string[]) => {
        seats.push({ holonId: b.holonId, keys });
        return seatResult ? seatResult(b, keys) : keys;
      }),
    };
  }

  it('a group code binds the group (through the port) and seats it, once', async () => {
    const db = fakeDb();
    const { code, record } = issueLinkCode({ scope: 'group', binding: wa, issuedBy: 'pk', secret: SECRET, now: T0 });
    await storeLinkCode(db, record);
    expect(await findLinkCode(db, code.toLowerCase(), SECRET)).toEqual(record);
    const p = ports(() => ['cy', 'bo']);
    const presence: LinkPresence = {
      scope: 'group',
      provider: 'signal',
      chatId: 'grp',
      chatName: 'Orto',
      actorKey: 'cy',
      actorIsChatAdmin: true,
      actorIsOperator: false,
      current: null,
    };
    const res = await redeemHolonLink(db, { code, secret: SECRET, presence, ...p, now: T0 + 1 });
    expect(res).toMatchObject({ ok: true, scope: 'group', holonId: 'h1', seated: ['cy', 'bo'], binding: { id: 'signal:grp' } });
    expect(p.bound.map((b) => b.id)).toEqual(['signal:grp']);
    expect(p.seats).toEqual([{ holonId: 'h1', keys: [] }]);
    expect(db.data.get(`${LINK_CODES_NAMESPACE}/${LINK_CODES_LENS}`)!.get(record.id)).toMatchObject({ usedAt: T0 + 1, usedBy: 'signal:grp' });
    expect(await redeemHolonLink(db, { code, secret: SECRET, presence, ...p })).toEqual({ ok: false, refused: 'used' });
  });

  it('a Telegram code redeemed on WhatsApp seats the WhatsApp key in the personal holon and projects it', async () => {
    const db = fakeDb();
    const real = issueLinkCode({ scope: 'person', provider: 'telegram', key: TG_PK, personalHolon: TG_ID, secret: SECRET, now: T0 });
    await storeLinkCode(db, real.record);
    const p = ports();
    const maySeat = vi.fn(async () => true);
    const res = await redeemHolonLink(db, {
      code: real.code,
      secret: SECRET,
      presence: { scope: 'person', account: { provider: 'whatsapp', key: WA_PK } },
      seat: p.seat,
      bind: p.bind,
      maySeat,
      now: T0 + 1,
    });
    expect(res).toMatchObject({
      ok: true,
      scope: 'person',
      holonId: TG_ID,
      seated: [WA_PK],
      person: { telegramId: TG_ID, key: WA_PK, surface: 'whatsapp', keys: [WA_PK], alreadyLinked: false },
    });
    expect(maySeat).toHaveBeenCalledWith(TG_ID);
    expect(p.seats).toEqual([{ holonId: TG_ID, keys: [WA_PK] }]);
    expect(p.bind).not.toHaveBeenCalled();
    expect(await getLinkedKeys(db, { id: TG_ID })).toEqual([WA_PK]);
    expect(await personOfAccount(db, 'whatsapp', WA_PK)).toBe(TG_ID);
    // privacy: every stored link record holds opaque ids only
    const stored = JSON.stringify([
      ...db.data.get(`${LINK_CODES_NAMESPACE}/${LINK_CODES_LENS}`)!.values(),
      ...db.data.get(`${LINK_CODES_NAMESPACE}/${PERSON_BINDINGS_LENS}`)!.values(),
    ]);
    expect(stored).not.toContain(real.code);
    expect(stored).not.toMatch(/@lid|@s\.whatsapp/);
  });

  it('a WhatsApp code redeemed on Telegram does the same, naming the Telegram user', async () => {
    const db = fakeDb();
    const { code, record } = issueLinkCode({ scope: 'person', provider: 'whatsapp', key: WA_PK, secret: SECRET, now: T0 });
    await storeLinkCode(db, record);
    const p = ports();
    const res = await redeemHolonLink(db, {
      code,
      secret: SECRET,
      presence: {
        scope: 'person',
        account: { provider: 'telegram', key: TG_PK, personalHolon: TG_ID },
        telegramUser: { id: 42, username: 'ann', first_name: 'Ann' },
      },
      seat: p.seat,
      now: T0 + 1,
    });
    expect(res).toMatchObject({ ok: true, holonId: TG_ID, person: { key: WA_PK, surface: 'whatsapp' } });
    expect(await db.get(TG_ID, 'users', TG_ID)).toMatchObject({ username: 'ann', linkedKeys: [WA_PK] });
  });

  it('a bot that cannot seat in the person refuses BEFORE spending the code', async () => {
    const db = fakeDb();
    const { code, record } = issueLinkCode({ scope: 'person', provider: 'telegram', key: TG_PK, personalHolon: TG_ID, secret: SECRET, now: T0 });
    await storeLinkCode(db, record);
    const p = ports();
    const res = await redeemHolonLink(db, {
      code,
      secret: SECRET,
      presence: { scope: 'person', account: { provider: 'whatsapp', key: WA_PK } },
      seat: p.seat,
      maySeat: async () => false,
      now: T0 + 1,
    });
    expect(res).toEqual({ ok: false, refused: 'cannot-seat' });
    expect(p.seat).not.toHaveBeenCalled();
    expect((await findLinkCode(db, code, SECRET))?.usedAt).toBeUndefined();
    expect(await getLinkedKeys(db, { id: TG_ID })).toEqual([]);
  });

  it('never moves a key bound to another person; after their unlink it is free', async () => {
    const db = fakeDb();
    const redeemOn = async (telegramId: string, now: number) => {
      const { code, record } = issueLinkCode({ scope: 'person', provider: 'whatsapp', key: WA_PK, secret: SECRET, now });
      await storeLinkCode(db, record);
      const res = await redeemHolonLink(db, {
        code,
        secret: SECRET,
        presence: { scope: 'person', account: { provider: 'telegram', key: 'f'.repeat(63) + telegramId.slice(-1), personalHolon: telegramId } },
        seat: async (_b, keys) => keys,
        now: now + 1,
      });
      return { res, record };
    };
    expect((await redeemOn('42', T0)).res.ok).toBe(true);
    const stolen = await redeemOn('43', T0 + 10);
    expect(stolen.res).toEqual({ ok: false, refused: 'linked-elsewhere' });
    expect(await getLinkedKeys(db, { id: '43' })).toEqual([]);
    expect((await findLinkCode(db, 'x', SECRET))).toBeNull();
    const rec = db.data.get(`${LINK_CODES_NAMESPACE}/${LINK_CODES_LENS}`)!.get(stolen.record.id);
    expect(rec.usedAt).toBeUndefined();

    await unlinkUserKey(db, { id: '42' }, WA_PK);
    expect(await personOfAccount(db, 'whatsapp', WA_PK)).toBeNull();
    const moved = await redeemOn('43', T0 + 20);
    expect(moved.res).toMatchObject({ ok: true, holonId: '43' });
    expect(await personOfAccount(db, 'whatsapp', WA_PK)).toBe('43');
  });

  it('re-linking a key the person already holds is ok and says so', async () => {
    const db = fakeDb();
    const once = async (now: number) => {
      const { code, record } = issueLinkCode({ scope: 'person', provider: 'whatsapp', key: WA_PK, secret: SECRET, now });
      await storeLinkCode(db, record);
      return redeemHolonLink(db, {
        code,
        secret: SECRET,
        presence: { scope: 'person', account: { provider: 'telegram', key: TG_PK, personalHolon: TG_ID } },
        seat: async (_b, keys) => keys,
        now: now + 1,
      });
    };
    await once(T0);
    expect(await once(T0 + 10)).toMatchObject({ ok: true, person: { alreadyLinked: true, keys: [WA_PK] } });
  });

  it('refuses unknown and mistyped codes and a wrong secret', async () => {
    const db = fakeDb();
    const { code, record } = issueLinkCode({ scope: 'person', provider: 'whatsapp', key: WA_PK, secret: SECRET, now: T0 });
    await storeLinkCode(db, record);
    const presence: LinkPresence = { scope: 'person', account: { provider: 'telegram', key: TG_PK, personalHolon: TG_ID } };
    const seat = async () => [];
    expect(await redeemHolonLink(db, { code: 'nope', secret: SECRET, presence, seat })).toEqual({ ok: false, refused: 'unknown-code' });
    expect(await redeemHolonLink(db, { code, secret: 'other', presence, seat, now: T0 })).toEqual({ ok: false, refused: 'unknown-code' });
    expect(await redeemHolonLink(db, { code, secret: SECRET, presence, seat, now: T0 + 16 * 60_000 })).toEqual({ ok: false, refused: 'expired' });
  });
});
