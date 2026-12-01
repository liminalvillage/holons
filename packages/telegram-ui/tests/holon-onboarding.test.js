// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Onboarding into a holon, answered from Telegram (src/HolonOnboarding.js):
// a request to a holon with an onboarding is walked through its steps — a
// DM per step, Confirm buttons for the admins — and linked at the end.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { bytesToHex } from 'nostr-tools/utils';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { createHoloSphere, signerFromSecretKey } from '@holons/core/holosphere';
import { deriveTelegramNostrKey } from '@holons/core/auth';
import { holonMembers, syncMembersLog } from '@holons/core/protocol';
import { joinRequestRecords } from '@holons/core/holons';
import { dnaHash, putGene, readGenes } from '@holons/core/dna';
import {
  onboardingCardId,
  readProfile,
  saveOnboarding,
  saveProfile,
  readAnswers,
  readOnboardingAnswers,
} from '@holons/core/onboarding';
import JoinRequests from '../src/JoinRequests.js';
import { setProjectionHostForTests } from '../src/createHoloSphere.js';

const key = () => {
  const sk = generateSecretKey();
  return { sk: bytesToHex(sk), pk: getPublicKey(sk) };
};
const B = key(); // the bot: the chat holon's key
const T = '-1009876543210';
const APP = 'onboarding-bot-test';
const SECRET = 'onboarding-test-secret';
const ADA = '4242';

const steps = [
  {
    id: 'profile',
    title: 'Your profile',
    cards: [
      { id: 'profile', title: 'Fill in your profile', confirm: 'profile' },
    ],
  },
  {
    id: 'call',
    title: 'Onboarding call',
    cards: [{ id: 'call', title: 'Have your call', confirm: 'admin' }],
  },
  {
    id: 'arrival',
    title: 'Before you arrive',
    cards: [{ id: 'video', title: 'Watch the video', confirm: 'self' }],
  },
];

let open = [];
afterEach(async () => {
  setProjectionHostForTests(null);
  for (const hs of open) await hs.close();
  open = [];
});

async function setup() {
  const hs = createHoloSphere({
    appName: APP,
    privateKey: B.sk,
    store: { adapter: 'memory' },
  });
  open.push(hs);
  hs.publishNostrEvents = () => {};
  await syncMembersLog(hs, T, new Map());
  await saveOnboarding(hs, T, { enabled: true, steps });
  let messageId = 100;
  const telegram = {
    sendMessage: vi.fn(async () => ({ message_id: ++messageId })),
    getChatMember: vi.fn(async () => ({
      status: 'left',
      user: { id: 4242, first_name: 'Ada' },
    })),
  };
  const service = new JoinRequests(null, hs, null, {
    derivationSecret: SECRET,
    signer: signerFromSecretKey(B.sk),
    isAdmin: async () => true,
  });
  service.bot = { telegram };
  service.onboarding.bot = { telegram, botInfo: { username: 'TestBot' } };
  const sent = () =>
    telegram.sendMessage.mock.calls.map(([chat, text, extra]) => ({
      chat: String(chat),
      text,
      extra,
    }));
  const buttons = m => (m.extra?.reply_markup?.inline_keyboard ?? []).flat();
  const cb = (data, chat, from) => {
    const [action, ...rest] = data.split(':');
    return {
      chat: { id: Number(chat) },
      from,
      match: [data, ...rest],
      answerCbQuery: vi.fn(async () => {}),
      editMessageText: vi.fn(async () => {}),
      action,
    };
  };
  return { hs, telegram, service, sent, buttons, cb };
}

describe('a holon with an onboarding', () => {
  it('walks a Telegram applicant through it and links the key at the end', async () => {
    const { hs, service, sent, buttons, cb } = await setup();
    const ada = deriveTelegramNostrKey(ADA, SECRET);
    const reply = vi.fn(async () => {});
    const start = { from: { id: 4242, first_name: 'Ada' }, reply };

    expect(await service.askFromTelegram(start, T)).toBe('onboarding');
    expect((await joinRequestRecords(hs, T)).get(ada.publicKey)).toMatchObject({
      status: 'pending',
      home: ADA,
      step: 'profile',
    });
    // The group hears of it; Ada gets her first step, not the old Link/Decline.
    const first = sent();
    expect(
      first.some(m => m.chat === T && /started this holon/.test(m.text))
    ).toBe(true);
    expect(
      first.flatMap(buttons).some(b => /^joinok:/.test(b.callback_data ?? ''))
    ).toBe(false);
    expect(first.find(m => m.chat === ADA).text).toMatch(
      /Fill in your profile/
    );

    // Profile filled in (the /onboarding wizard writes the same record) → the sweep moves her on.
    await saveProfile(hs, ADA, { first_name: 'Ada', ikigai: 'bread' });
    await service.onboarding.sweep();
    const ask = sent().find(
      m => m.chat === T && /An ambassador ticks/.test(m.text)
    );
    const confirm = buttons(ask)[0].callback_data;
    expect(confirm).toBe(`onbok:${ada.publicKey.slice(0, 16)}:1:0`);
    expect(Buffer.byteLength(confirm)).toBeLessThanOrEqual(64);

    // An admin confirms the call → the last step reaches her DM with a Done button.
    const press = cb(confirm, T, { id: 7, username: 'boss' });
    await service.onboarding.confirm(press);
    expect(press.editMessageText.mock.calls[0][0]).toMatch(/ticked by @boss/);
    const dm = sent()
      .filter(m => m.chat === ADA)
      .at(-1);
    expect(dm.text).toMatch(/Watch the video/);
    const done = buttons(dm).find(b =>
      /^onbdone:/.test(b.callback_data ?? '')
    ).callback_data;
    expect(done).toBe(`onbdone:${T}:2:0`);

    // Someone else pressing her button ticks nothing.
    const stranger = cb(done, '999', { id: 999 });
    await service.onboarding.done(stranger);
    expect((await holonMembers(hs, T)).has(ada.publicKey)).toBe(false);

    await service.onboarding.done(cb(done, ADA, { id: 4242 }));
    expect(
      await hs.get(ADA, 'quests', onboardingCardId(T, 'arrival', 'video'))
    ).toMatchObject({ status: 'completed' });
    expect((await holonMembers(hs, T)).get(ada.publicKey)).toBe('member');
    expect(
      sent()
        .filter(m => m.chat === ADA)
        .at(-1).text
    ).toMatch(/Your key is linked/);
    expect((await joinRequestRecords(hs, T)).get(ada.publicKey)).toMatchObject({
      status: 'approved',
    });

    // Asking again: already in.
    expect(await service.askFromTelegram(start, T)).toBe('seated');
    service.shutdown();
  });

  it('asks the fields a profile card names, one reply at a time', async () => {
    const { hs, service, sent, buttons, cb } = await setup();
    await saveOnboarding(hs, T, {
      enabled: true,
      steps: [
        {
          id: 'stay',
          title: 'Your stay',
          cards: [
            {
              id: 'stay',
              title: 'Tell us about your stay',
              confirm: 'profile',
              fields: [
                { key: 'arrival', label: 'Arrival date', type: 'date' },
                { key: 'diet', label: 'Anything you do not eat?' },
              ],
            },
          ],
        },
        steps[1],
      ],
    });
    const ada = deriveTelegramNostrKey(ADA, SECRET);
    await service.askFromTelegram(
      { from: { id: 4242, first_name: 'Ada' }, reply: vi.fn(async () => {}) },
      T
    );
    const dm = sent().find(m => m.chat === ADA);
    expect(dm.text).toMatch(
      /still needed: Arrival date, Anything you do not eat\?/
    );
    const fill = buttons(dm).find(b => /^onbfill:/.test(b.callback_data ?? ''));
    expect(fill.callback_data).toBe(`onbfill:${T}:0:0`);

    await service.onboarding.fill(cb(fill.callback_data, ADA, { id: 4242 }));
    const prompt = () =>
      sent()
        .filter(m => m.chat === ADA)
        .at(-1);
    expect(prompt().text).toMatch(/Arrival date/);
    expect(prompt().extra.reply_markup.force_reply).toBe(true);

    const reply = (text, to) => ({
      chat: { id: 4242, type: 'private' },
      from: { id: 4242 },
      message: { text, reply_to_message: { message_id: to } },
    });
    const next = vi.fn();
    // Not a reply to the question: someone else's turn.
    await service.onboarding.answer(reply('hello', 1), next);
    expect(next).toHaveBeenCalledOnce();

    const id = () => service.onboarding.asking.get(ADA).prompt;
    // Not a date: asked again.
    await service.onboarding.answer(reply('next week', id()), next);
    expect(prompt().text).toMatch(/Arrival date/);
    await service.onboarding.answer(reply('2026-11-03', id()), next);
    expect(prompt().text).toMatch(/Anything you do not eat/);
    await service.onboarding.answer(reply('nuts', id()), next);

    // The catalog field on the profile; the holon's own question sealed.
    expect(await readProfile(hs, ADA)).toMatchObject({
      arrival: '2026-11-03',
    });
    expect(await readProfile(hs, ADA)).not.toHaveProperty('diet');
    expect((await readAnswers(hs, ADA, T))?.answers).toEqual({ diet: 'nuts' });
    expect(await readOnboardingAnswers(hs, ADA, T)).toMatchObject({
      arrival: '2026-11-03',
      diet: 'nuts',
    });
    expect(service.onboarding.asking.has(ADA)).toBe(false);
    expect((await joinRequestRecords(hs, T)).get(ada.publicKey)).toMatchObject({
      step: 'call',
    });
    service.shutdown();
  });

  it('holds the link when the DNA changes mid-way, says so, and links after the re-ask', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { hs, service, sent, buttons } = await setup();
      await saveOnboarding(hs, T, {
        enabled: true,
        steps: [steps[2]],
      });
      await putGene(hs, T, {
        kind: 'values',
        title: 'Values',
        alleles: [{ title: 'Care', body: 'We look after each other.' }],
      });
      const ada = deriveTelegramNostrKey(ADA, SECRET);
      const start = { from: { id: 4242, first_name: 'Ada' }, reply: vi.fn() };
      const first = dnaHash(await readGenes(hs, T));
      expect(await service.askFromTelegram(start, T, first)).toBe('onboarding');

      // An admin rewrites the DNA while she is on her last step.
      vi.setSystemTime(Date.now() + 5000);
      await putGene(hs, T, {
        id: 'values',
        alleles: [{ title: 'Care', body: 'And the land.' }],
      });
      const done = buttons(
        sent()
          .filter(m => m.chat === ADA)
          .at(-1)
      ).find(b => /^onbdone:/.test(b.callback_data ?? '')).callback_data;
      const press = {
        chat: { id: Number(ADA) },
        from: { id: 4242 },
        match: [done, ...done.split(':').slice(1)],
        answerCbQuery: vi.fn(async () => {}),
      };
      await service.onboarding.done(press);

      // Every step is done, but nothing is linked; she is told why, with the way back.
      expect((await holonMembers(hs, T)).has(ada.publicKey)).toBe(false);
      const record = (await joinRequestRecords(hs, T)).get(ada.publicKey);
      expect(record).toMatchObject({ status: 'pending', blocked: 'dna' });
      const dm = sent()
        .filter(m => m.chat === ADA)
        .at(-1);
      expect(dm.text).toMatch(/changed since you agreed/);
      expect(buttons(dm).map(b => b.callback_data)).toEqual([`dnas:${T}`]);

      // She walks the new DNA and asks again: the record takes it, she is linked.
      vi.setSystemTime(Date.now() + 5000);
      const second = dnaHash(await readGenes(hs, T));
      expect(second).not.toBe(first);
      await service.askFromTelegram(start, T, second);
      expect((await holonMembers(hs, T)).get(ada.publicKey)).toBe('member');
      expect(
        (await joinRequestRecords(hs, T)).get(ada.publicKey)
      ).toMatchObject({ status: 'approved', dna: second });
      service.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a holon without an onboarding to Link / Decline', async () => {
    const { hs, service, sent, buttons } = await setup();
    await saveOnboarding(hs, T, { enabled: false, steps });
    const reply = vi.fn(async () => {});
    expect(
      await service.askFromTelegram(
        { from: { id: 4242, first_name: 'Ada' }, reply },
        T
      )
    ).toBe('posted');
    expect(
      sent()
        .flatMap(buttons)
        .some(b => /^joinok:/.test(b.callback_data ?? ''))
    ).toBe(true);
    service.shutdown();
  });
});
