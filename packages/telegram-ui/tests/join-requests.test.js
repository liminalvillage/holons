// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Join requests reach the Telegram group (src/JoinRequests.js): a proven
// group member is linked at once, anyone else is announced for the chat's
// admins — once — and an approved key stays seated through the roster sync.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { bytesToHex } from 'nostr-tools/utils';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { createHoloSphere, signerFromSecretKey } from '@holons/core/holosphere';
import { deriveTelegramNostrKey } from '@holons/core/auth';
import i18next from 'i18next';
import {
  addHolonMember,
  holonMembers,
  removeHolonMember,
  syncMembersLog,
} from '@holons/core/protocol';
import {
  approvedJoinKeys,
  declineJoin,
  joinRequestRecords,
  joinReviewId,
  parseJoinRequest,
} from '@holons/core/holons';
import { dnaHash, putGene, readGenes } from '@holons/core/dna';
import { groupJoinRequestTemplate } from '@holons/core/nostr';
import JoinRequests from '../src/JoinRequests.js';
import {
  createTrustCache,
  setProjectionHostForTests,
} from '../src/createHoloSphere.js';
import { botKeys } from '../src/custody.js';

const key = () => {
  const sk = generateSecretKey();
  return { sk: bytesToHex(sk), pk: getPublicKey(sk) };
};
const B = key(); // the bot: the chat holon's key
const A = key(); // a person on their own Nostr key
const C = key();
const T = '-1009876543210';
const APP = 'join-bot-test';
const SECRET = 'join-test-secret';
const until = async (check, ms = 3000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await check()) return true;
    await new Promise(r => setTimeout(r, 25));
  }
  return check();
};

let open = [];
afterEach(async () => {
  setProjectionHostForTests(null);
  for (const hs of open) await hs.close();
  open = [];
});

/** The bot's instance with the chat founded, and a service over a fake Telegram. */
async function setup({ chatMember, admin = true } = {}) {
  const hs = createHoloSphere({
    appName: APP,
    privateKey: B.sk,
    store: { adapter: 'memory' },
  });
  open.push(hs);
  hs.publishNostrEvents = () => {};
  // The bot founds a chat's member log the way its roster sync does.
  await syncMembersLog(hs, T, new Map());
  let messageId = 100;
  const telegram = {
    sendMessage: vi.fn(async () => ({ message_id: ++messageId })),
    getChatMember: vi.fn(async (...args) => {
      if (!chatMember) throw new Error('user not found');
      return chatMember(...args);
    }),
  };
  const service = new JoinRequests(null, hs, null, {
    derivationSecret: SECRET,
    signer: signerFromSecretKey(B.sk),
    isAdmin: async () => admin,
  });
  service.bot = { telegram };
  // A request as a person's surface signs it (any DNA hash, or none).
  const ask = (sk, { reason = '', telegramId, dna, now } = {}) =>
    parseJoinRequest(
      signerFromSecretKey(sk).sign(
        groupJoinRequestTemplate(
          {
            appName: APP,
            holonPubkey: B.pk,
            ...(now ? { now } : {}),
          },
          T,
          reason,
          telegramId,
          dna
        )
      )
    );
  const press = (pubkey, from = { id: 7, username: 'boss' }) => ({
    chat: { id: Number(T), type: 'supergroup' },
    from,
    match: [null, pubkey.slice(0, 32)],
    answerCbQuery: vi.fn(async () => {}),
    editMessageText: vi.fn(async () => {}),
  });
  return { hs, telegram, service, ask, press };
}

describe('a join request for a Telegram group', () => {
  it('from an own Nostr key is posted once, with buttons for the admins', async () => {
    const { hs, telegram, service, ask } = await setup();
    const req = ask(A.sk, { reason: 'Alice <b>' });
    expect(await service.handle(req)).toBe('posted');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
    const [chat, text, extra] = telegram.sendMessage.mock.calls[0];
    expect(chat).toBe(T);
    expect(text).toContain('<b>Alice &lt;b&gt;</b>');
    expect(text).toMatch(/own Nostr key: <code>npub1/);
    const buttons = extra.reply_markup.inline_keyboard.flat();
    expect(buttons.map(b => b.callback_data)).toEqual([
      `joinok:${A.pk.slice(0, 32)}`,
      `joinno:${A.pk.slice(0, 32)}`,
    ]);
    expect(buttons.every(b => Buffer.byteLength(b.callback_data) <= 64)).toBe(
      true
    );
    expect((await joinRequestRecords(hs, T)).get(A.pk)).toMatchObject({
      status: 'pending',
      messageId: 101,
      eventId: req.eventId,
    });
    // A replay, or a second ask while the first is open: nothing new.
    expect(await service.handle(req)).toBe('known');
    expect(await service.handle(ask(A.sk, { reason: 'Alice' }))).toBe('known');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('answers each event once: a group in the group, a keyed holon to its admins, a person never', async () => {
    const { service, ask } = await setup();
    service.settleMs = 0;
    const handle = vi.spyOn(service, 'handle').mockResolvedValue('posted');
    const tell = vi.spyOn(service, 'tellAdmins').mockResolvedValue('told');
    const req = ask(A.sk);
    service.onRequest(req);
    service.onRequest(req);
    const keyed = {
      ...req,
      eventId: 'f'.repeat(64),
      holon: 'holon_aaaaaaaaaaaaaaaa',
    };
    service.onRequest(keyed);
    service.onRequest(keyed);
    service.onRequest({ ...req, eventId: 'e'.repeat(64), holon: '4242' });
    await until(
      () => handle.mock.calls.length > 0 && tell.mock.calls.length > 0
    );
    expect(handle).toHaveBeenCalledTimes(1);
    expect(tell).toHaveBeenCalledTimes(1);
    expect(tell.mock.calls[0][0].holon).toBe('holon_aaaaaaaaaaaaaaaa');
    service.shutdown();
  });

  it('links a proven Telegram member of the group without asking anyone', async () => {
    const ada = deriveTelegramNostrKey('4242', SECRET);
    const { hs, telegram, service, ask } = await setup({
      chatMember: async () => ({
        status: 'member',
        user: { id: 4242, first_name: 'Ada', username: 'ada' },
      }),
    });
    const req = ask(ada.privateKey, { reason: 'Ada', telegramId: 4242 });
    expect(await service.handle(req)).toBe('linked');
    expect(telegram.getChatMember).toHaveBeenCalledWith(T, 4242);
    expect(telegram.sendMessage).not.toHaveBeenCalled();
    expect((await holonMembers(hs, T)).get(ada.publicKey)).toBe('member');
    expect(await hs.get(T, 'users', '4242')).toMatchObject({
      id: 4242,
      first_name: 'Ada',
      username: 'ada',
    });
    expect(await service.handle(req)).toBe('seated');
  });

  it('links a proven member only with the current DNA; a re-ask with it links them', async () => {
    const ada = deriveTelegramNostrKey('4242', SECRET);
    const { hs, telegram, service, ask } = await setup({
      chatMember: async () => ({
        status: 'member',
        user: { id: 4242, first_name: 'Ada' },
      }),
    });
    await putGene(hs, T, {
      kind: 'values',
      title: 'Values',
      alleles: [{ title: 'Care' }],
    });
    const hash = dnaHash(await readGenes(hs, T));
    const t0 = Math.floor(Date.now() / 1000);
    // Agreed to no DNA: the admins decide, and see why.
    const first = ask(ada.privateKey, {
      reason: 'Ada',
      telegramId: 4242,
      now: () => t0,
    });
    expect(await service.handle(first)).toBe('posted');
    const text = telegram.sendMessage.mock.calls[0][1];
    expect(text).toMatch(
      /in this group, but their request does not carry the current DNA/
    );
    expect(text).toMatch(/DNA not acknowledged/);
    expect((await holonMembers(hs, T)).has(ada.publicKey)).toBe(false);
    // She walks the DNA and asks again: the record takes the hash, she is linked.
    const again = ask(ada.privateKey, {
      reason: 'Ada',
      telegramId: 4242,
      dna: hash,
      now: () => t0 + 5,
    });
    expect(await service.handle(again)).toBe('linked');
    expect((await holonMembers(hs, T)).get(ada.publicKey)).toBe('member');
    expect((await joinRequestRecords(hs, T)).get(ada.publicKey)).toMatchObject({
      status: 'approved',
      dna: hash,
      eventId: again.eventId,
    });
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('never links a proven member when the DNA cannot be read: the admins decide', async () => {
    const ada = deriveTelegramNostrKey('4242', SECRET);
    const { hs, telegram, service, ask } = await setup({
      chatMember: async () => ({
        status: 'member',
        user: { id: 4242, first_name: 'Ada' },
      }),
    });
    const getAll = hs.getAll.bind(hs);
    hs.getAll = async (holon, lens, ...rest) => {
      if (lens === 'genes') throw new Error('relay down');
      return getAll(holon, lens, ...rest);
    };
    const t0 = Math.floor(Date.now() / 1000);
    const first = ask(ada.privateKey, {
      reason: 'Ada',
      telegramId: 4242,
      now: () => t0,
    });
    expect(await service.handle(first)).toBe('posted');
    expect((await holonMembers(hs, T)).has(ada.publicKey)).toBe(false);
    const text = telegram.sendMessage.mock.calls[0][1];
    expect(text).toMatch(/DNA could not be read/);
    expect(text).toMatch(/DNA not readable/);
    // A re-ask on the pending record is no way round it.
    const again = ask(ada.privateKey, {
      reason: 'Ada',
      telegramId: 4242,
      now: () => t0 + 5,
    });
    expect(await service.handle(again)).toBe('known');
    expect((await holonMembers(hs, T)).has(ada.publicKey)).toBe(false);
    expect((await joinRequestRecords(hs, T)).get(ada.publicKey)).toMatchObject({
      status: 'pending',
    });
  });

  it('asks the admins about a proven Telegram user who is not in the group', async () => {
    const ada = deriveTelegramNostrKey('4242', SECRET);
    const { hs, telegram, service, ask } = await setup({
      chatMember: async () => ({
        status: 'left',
        user: { id: 4242, first_name: 'Ada', username: 'ada' },
      }),
    });
    expect(
      await service.handle(ask(ada.privateKey, { telegramId: 4242 }))
    ).toBe('posted');
    const text = telegram.sendMessage.mock.calls[0][1];
    expect(text).toContain('<b>Ada</b> (@ada)');
    expect(text).toMatch(/not in this group/);
    expect((await holonMembers(hs, T)).has(ada.publicKey)).toBe(false);
  });

  it('treats a Telegram claim the key does not prove as a plain key', async () => {
    const { hs, telegram, service, ask } = await setup({
      chatMember: async () => ({ status: 'member', user: { id: 4242 } }),
    });
    expect(
      await service.handle(ask(A.sk, { reason: 'Mallory', telegramId: 4242 }))
    ).toBe('posted');
    expect(telegram.getChatMember).not.toHaveBeenCalled();
    expect(telegram.sendMessage.mock.calls[0][1]).toMatch(/own Nostr key/);
    expect((await holonMembers(hs, T)).has(A.pk)).toBe(false);
  });
});

describe('a join request for a holon with no Telegram group', () => {
  const H = 'holon_aaaaaaaaaaaaaaaa';
  const ADMIN = '4242';
  // The holon as a screen founds it: the founder is a Telegram login, so
  // their key is the one their Telegram id derives.
  async function keyed({ known = true } = {}) {
    const ctx = await setup();
    const admin = deriveTelegramNostrKey(ADMIN, SECRET);
    await syncMembersLog(ctx.hs, H, new Map([[admin.publicKey, 'admin']]));
    await ctx.hs.put(H, 'settings', { id: H, name: 'Solstice <Celebration>' });
    // The bot has met the admin: their own holon is one it knows.
    if (known) await ctx.hs.put(ADMIN, 'settings', { id: ADMIN, name: 'Ada' });
    const ask = (sk, opts = {}) => ({ ...ctx.ask(sk, opts), holon: H });
    return { ...ctx, ask, admin };
  }

  it('tells the admin in their own chat with the bot, once, with a link to the holon', async () => {
    const { hs, telegram, service, ask } = await keyed();
    const req = ask(A.sk, { reason: 'Kamala' });
    expect(await service.tellAdmins(req)).toBe('told');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
    const [chat, text, extra] = telegram.sendMessage.mock.calls[0];
    expect(chat).toBe(ADMIN);
    expect(text).toContain('<b>Kamala</b>');
    expect(text).toContain('<b>Solstice &lt;Celebration&gt;</b>');
    expect(text).toMatch(/own Nostr key: <code>npub1/);
    expect(extra.reply_markup.inline_keyboard.flat()[0].url).toBe(
      `https://hubs.network/${H}?link=${A.pk}`
    );
    // Nothing is written to the holon: the bot holds no seat there.
    expect((await joinRequestRecords(hs, H)).size).toBe(0);
    // The admin also finds it as a task on their own board.
    expect(await hs.get(ADMIN, 'quests', joinReviewId(H, A.pk))).toMatchObject({
      title: 'Link Kamala to Solstice <Celebration>',
      status: 'ongoing',
      link: `https://hubs.network/${H}?link=${A.pk}`,
      participants: [{ id: 4242 }],
      joinReview: { holon: H, pubkey: A.pk },
    });
    // A replay — the same process or a restarted one over the same store.
    expect(await service.tellAdmins(req)).toBe('known');
    const restarted = new JoinRequests(null, hs, null, {
      derivationSecret: SECRET,
    });
    restarted.bot = { telegram };
    expect(await restarted.tellAdmins(req)).toBe('known');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('names a proven Telegram login so the admin can write to them', async () => {
    const { telegram, service, ask } = await keyed();
    const kamala = deriveTelegramNostrKey('6539', SECRET);
    const req = ask(kamala.privateKey, {
      reason: 'Kamala',
      telegramId: '6539',
    });
    expect(await service.tellAdmins(req)).toBe('told');
    const [, text] = telegram.sendMessage.mock.calls[0];
    expect(text).toContain('<b><a href="tg://user?id=6539">Kamala</a></b>');
    expect(text).toContain('signed in with Telegram');
  });

  it('closes the admin’s card once the person is linked, and only then', async () => {
    const { hs, service, ask } = await keyed();
    await service.tellAdmins(ask(A.sk, { reason: 'Kamala' }));
    const card = () => hs.get(ADMIN, 'quests', joinReviewId(H, A.pk));
    expect(await service.sweepReviews()).toBe(0);
    expect((await card()).status).toBe('ongoing');
    await addHolonMember(hs, H, A.pk, 'member');
    expect(await service.sweepReviews()).toBe(1);
    expect((await card()).status).toBe('completed');
    expect(await service.sweepReviews()).toBe(0);
  });

  it('closes the admin’s card once an admin declined the ask in the holon; a replay tells nobody', async () => {
    const { hs, telegram, service, ask } = await keyed();
    const t0 = Math.floor(Date.now() / 1000);
    const req = ask(A.sk, { reason: 'Kamala', now: () => t0 });
    await service.tellAdmins(req);
    const card = () => hs.get(ADMIN, 'quests', joinReviewId(H, A.pk));
    expect(await service.sweepReviews()).toBe(0);
    // Declined on an admin's screen: the holon's own record.
    await declineJoin(hs, H, req);
    expect(await service.sweepReviews()).toBe(1);
    expect((await card()).status).toBe('completed');
    expect(await service.sweepReviews()).toBe(0);
    // The same event again (a restart replays the relay): nobody is told.
    expect(await service.tellAdmins(req)).toBe('declined');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
    // A newer ask stands again and reaches the admin.
    const later = ask(A.sk, { reason: 'Kamala', now: () => t0 + 60 });
    expect(await service.tellAdmins(later)).toBe('told');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('tells someone who signed in with Telegram once they are linked', async () => {
    const { hs, telegram, service, ask } = await keyed();
    const kamala = deriveTelegramNostrKey('6539', SECRET);
    await service.tellAdmins(
      ask(kamala.privateKey, { reason: 'Kamala', telegramId: '6539' })
    );
    expect(await service.sweepReviews()).toBe(0);
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1); // the admin only
    await addHolonMember(hs, H, kamala.publicKey, 'member');
    expect(await service.sweepReviews()).toBe(1);
    const [chat, text, extra] = telegram.sendMessage.mock.calls[1];
    expect(chat).toBe('6539');
    expect(text).toContain('linked to <b>Solstice &lt;Celebration&gt;</b>');
    expect(JSON.stringify(extra)).toContain(`/${H}`);
    // Once.
    await service.sweepReviews();
    expect(telegram.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('a declined Telegram applicant is not messaged; a plain key never is', async () => {
    const { hs, telegram, service, ask } = await keyed();
    const kamala = deriveTelegramNostrKey('6539', SECRET);
    const req = ask(kamala.privateKey, {
      reason: 'Kamala',
      telegramId: '6539',
    });
    await service.tellAdmins(req);
    await declineJoin(hs, H, req);
    expect(await service.sweepReviews()).toBe(1);
    const own = ask(A.sk, { reason: 'Ada' });
    await service.tellAdmins(own);
    await addHolonMember(hs, H, A.pk, 'member');
    expect(await service.sweepReviews()).toBe(1);
    // Two admin notices, nothing to either applicant.
    expect(telegram.sendMessage.mock.calls.map(c => c[0])).toEqual([
      ADMIN,
      ADMIN,
    ]);
  });

  it('a Telegram applicant is told once linked even when no admin was reachable', async () => {
    const { hs, telegram, service, ask } = await keyed({ known: false });
    const kamala = deriveTelegramNostrKey('6539', SECRET);
    const req = ask(kamala.privateKey, {
      reason: 'Kamala',
      telegramId: '6539',
    });
    expect(await service.tellAdmins(req)).toBe('unreachable');
    // Unreachable admins are tried again on the next ask, not "known".
    expect(await service.tellAdmins(req)).toBe('unreachable');
    await addHolonMember(hs, H, kamala.publicKey, 'member');
    await service.sweepReviews();
    expect(telegram.sendMessage.mock.calls.map(c => c[0])).toEqual(['6539']);
  });

  it('an admin who blocked the bot still gets the card', async () => {
    const { hs, telegram, service, ask } = await keyed();
    telegram.sendMessage.mockRejectedValue(new Error('403: blocked'));
    expect(await service.tellAdmins(ask(A.sk))).toBe('told');
    expect(await hs.get(ADMIN, 'quests', joinReviewId(H, A.pk))).toBeTruthy();
  });

  it('says nothing about someone already linked', async () => {
    const { hs, telegram, service, ask } = await keyed();
    await addHolonMember(hs, H, A.pk, 'member');
    expect(await service.tellAdmins(ask(A.sk))).toBe('seated');
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('an admin the bot never met is unreachable', async () => {
    const unmet = await keyed({ known: false });
    expect(await unmet.service.tellAdmins(unmet.ask(A.sk))).toBe('unreachable');
    expect(unmet.telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('a re-ask from the same key (a new event) tells nobody again', async () => {
    const { telegram, service, ask } = await keyed();
    const t0 = Math.floor(Date.now() / 1000);
    const first = ask(A.sk, { reason: 'Kamala', now: () => t0 });
    expect(await service.tellAdmins(first)).toBe('told');
    const again = ask(A.sk, {
      reason: 'Kamala',
      dna: 'ab'.repeat(32),
      now: () => t0 + 5,
    });
    expect(again.eventId).not.toBe(first.eventId);
    expect(await service.tellAdmins(again)).toBe('known');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('a lost note does not tell an admin whose card is already dealt', async () => {
    const { hs, telegram, service, ask } = await keyed();
    const req = ask(A.sk, { reason: 'Kamala' });
    expect(await service.tellAdmins(req)).toBe('told');
    // A fresh disk: the bot's own notes are gone, the card is not.
    await hs.deleteAll('joinnotices', 'told');
    expect(await hs.getAll('joinnotices', 'told')).toEqual([]);
    const restarted = new JoinRequests(null, hs, null, {
      derivationSecret: SECRET,
    });
    restarted.bot = { telegram };
    expect(await restarted.tellAdmins(req)).toBe('told');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
    // The note is back, so the card is still closed once they are linked.
    await addHolonMember(hs, H, A.pk, 'member');
    expect(await restarted.sweepReviews()).toBe(1);
  });

  it('someone linked, then unlinked, who asks again is told again', async () => {
    const { hs, telegram, service, ask } = await keyed();
    const t0 = Math.floor(Date.now() / 1000);
    await service.tellAdmins(ask(A.sk, { reason: 'Kamala', now: () => t0 }));
    await addHolonMember(hs, H, A.pk, 'member');
    expect(await service.sweepReviews()).toBe(1);
    await removeHolonMember(hs, H, A.pk);
    expect((await holonMembers(hs, H)).has(A.pk)).toBe(false);
    const later = ask(A.sk, { reason: 'Kamala', now: () => t0 + 60 });
    expect(await service.tellAdmins(later)).toBe('told');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('a card that could not be read is left for the next sweep', async () => {
    const { hs, service, ask } = await keyed();
    await service.tellAdmins(ask(A.sk, { reason: 'Kamala' }));
    await addHolonMember(hs, H, A.pk, 'member');
    const get = hs.get.bind(hs);
    let down = true;
    hs.get = async (holon, lens, ...rest) => {
      if (down && lens === 'quests') throw new Error('relay down');
      return get(holon, lens, ...rest);
    };
    expect(await service.sweepReviews()).toBe(0);
    const note = (await hs.getAll('joinnotices', 'told'))[0];
    expect(note.open).not.toBe(false);
    down = false;
    expect(await service.sweepReviews()).toBe(1);
    expect((await hs.get(ADMIN, 'quests', joinReviewId(H, A.pk))).status).toBe(
      'completed'
    );
    expect((await hs.getAll('joinnotices', 'told'))[0].open).toBe(false);
  });

  it('finds an admin on a key they linked to their Telegram account', async () => {
    const ctx = await setup();
    const own = key();
    await syncMembersLog(ctx.hs, H, new Map([[own.pk, 'admin']]));
    await ctx.hs.put('42', 'users', {
      id: 42,
      first_name: 'Bo',
      linkedKeys: [own.pk.toUpperCase()],
    });
    const req = { ...ctx.ask(A.sk, { reason: 'Kamala' }), holon: H };
    expect(await ctx.service.tellAdmins(req)).toBe('told');
    expect(ctx.telegram.sendMessage).toHaveBeenCalledTimes(1);
    expect(ctx.telegram.sendMessage.mock.calls[0][0]).toBe('42');
    expect(
      await ctx.hs.get('42', 'quests', joinReviewId(H, A.pk))
    ).toMatchObject({ joinReview: { holon: H, pubkey: A.pk } });
  });

  it('writes to each admin in their own language', async () => {
    const { hs, telegram, service, ask } = await keyed();
    service.settings = {
      getLanguage: async holon => (holon === ADMIN ? 'it' : 'en'),
    };
    const t = vi
      .spyOn(i18next, 't')
      .mockImplementation((k, o) =>
        o?.lng === 'it' && k === 'joinAsksHolon'
          ? `🔑 <b>${o.name}</b> chiede di collegarsi a <b>${o.holon}</b>.`
          : o?.lng === 'it' && k === 'joinReviewTitle'
            ? `Collega ${o.name} a ${o.holon}`
            : o?.defaultValue
      );
    try {
      expect(await service.tellAdmins(ask(A.sk, { reason: 'Kamala' }))).toBe(
        'told'
      );
    } finally {
      t.mockRestore();
    }
    expect(telegram.sendMessage.mock.calls[0][1]).toContain(
      'chiede di collegarsi a'
    );
    expect((await hs.get(ADMIN, 'quests', joinReviewId(H, A.pk))).title).toBe(
      'Collega Kamala a Solstice <Celebration>'
    );
  });
});

describe('Approve / Decline in the group', () => {
  it('refuses anyone who is not an admin of the chat', async () => {
    const { hs, service, ask, press } = await setup({ admin: false });
    await service.handle(ask(A.sk, { reason: 'Alice' }));
    const ctx = press(A.pk);
    await service.decide(ctx, 'approved');
    expect(ctx.answerCbQuery.mock.calls[0][0]).toMatch(/admins/i);
    expect(ctx.editMessageText).not.toHaveBeenCalled();
    expect((await holonMembers(hs, T)).has(A.pk)).toBe(false);
  });

  it('a Telegram login linked by an admin hears it in their own chat', async () => {
    // In Telegram, but not in the group: the admins decide.
    const { telegram, service, ask, press } = await setup();
    const kamala = deriveTelegramNostrKey('6539', SECRET);
    await service.handle(
      ask(kamala.privateKey, { reason: 'Kamala', telegramId: '6539' })
    );
    await service.decide(press(kamala.publicKey), 'approved');
    const [chat, text] = telegram.sendMessage.mock.calls.at(-1);
    expect(chat).toBe('6539');
    expect(text).toMatch(/You are linked to/);
  });

  it('an approved key is seated and stays seated through the roster sync', async () => {
    const { hs, telegram, service, ask, press } = await setup();
    await service.handle(ask(A.sk, { reason: 'Alice' }));
    const ctx = press(A.pk);
    await service.decide(ctx, 'approved');
    expect((await holonMembers(hs, T)).get(A.pk)).toBe('member');
    expect(await approvedJoinKeys(hs, T)).toEqual([A.pk]);
    expect(ctx.editMessageText.mock.calls[0][0]).toMatch(
      /<b>Alice<\/b> is linked.*@boss/
    );
    // Their own key, no Telegram login: nobody to message.
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
    // Pressed again: closed.
    const again = press(A.pk);
    await service.decide(again, 'approved');
    expect(again.answerCbQuery.mock.calls[0][0]).toMatch(/no longer open/);

    // The roster sync prunes what the bot seated and the roster does not
    // name (C) — and must leave the approved key alone.
    await addHolonMember(hs, T, C.pk, 'member');
    await hs.put(T, 'users', { id: 1, first_name: 'Bea' });
    setProjectionHostForTests(hs);
    const trust = createTrustCache(B.pk, botKeys(SECRET), 0);
    expect(await trust.trustedAuthors(T)).toEqual(
      expect.arrayContaining([B.pk, A.pk])
    );
    expect(
      await until(async () => !(await holonMembers(hs, T)).has(C.pk))
    ).toBe(true);
    const bea = deriveTelegramNostrKey(1, SECRET).publicKey;
    const members = await holonMembers(hs, T);
    expect(members.get(A.pk)).toBe('member');
    expect(members.get(bea)).toBe('member');
    // The joiner's seeded record (id = their key) derives nobody.
    expect(await hs.get(T, 'users', A.pk)).toMatchObject({
      first_name: 'Alice',
    });
    expect(members.size).toBe(3);
  });

  it('a declined request is settled and not posted again that day', async () => {
    const { hs, telegram, service, ask, press } = await setup();
    await service.handle(ask(A.sk, { reason: 'Alice' }));
    const ctx = press(A.pk);
    await service.decide(ctx, 'declined');
    expect((await joinRequestRecords(hs, T)).get(A.pk)).toMatchObject({
      status: 'declined',
      by: '7',
    });
    expect((await holonMembers(hs, T)).has(A.pk)).toBe(false);
    expect(ctx.editMessageText.mock.calls[0][0]).toMatch(/declined by @boss/);
    const later = ask(A.sk, {
      reason: 'Alice',
      now: () => Math.floor(Date.now() / 1000) + 5,
    });
    expect(await service.handle(later)).toBe('limited');
    service.now = () => Math.floor(Date.now() / 1000) + 2 * 86400;
    expect(await service.handle(later)).toBe('posted');
    expect(telegram.sendMessage).toHaveBeenCalledTimes(2);
  });
});
