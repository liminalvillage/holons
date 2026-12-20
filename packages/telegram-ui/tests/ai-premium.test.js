// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The assistant on demand (src/AIChat.ts) and AI premium on Telegram
// (src/Premium.ts): who is addressed, the premium gate before any AI turn,
// and a Stars payment becoming a billing-key grant.

import { describe, it, expect, vi } from 'vitest';
import { createSecretCustody } from '@holons/core/auth';
import { createHoloSphere } from '@holons/core/holosphere';
import {
  billingSigner,
  createPremiumChecker,
  starsPayload,
  readPremium,
} from '@holons/core/premium';
import {
  isAddressedToBot,
  isCommandText,
  textWithoutBotMention,
} from '../src/aiAddressing.ts';
import AIChat from '../src/AIChat.ts';
import Premium from '../src/Premium.ts';

const BOT = { id: 999, username: 'HolonsBot' };
const GROUP = -100123;

const mention = (text, extra = {}) => ({
  text,
  entities: [{ type: 'mention', offset: text.indexOf('@'), length: 10 }],
  from: { id: 7, first_name: 'Ada' },
  ...extra,
});

describe('addressing', () => {
  it('a mention or a reply to the bot addresses it; commands never do', () => {
    expect(isAddressedToBot(mention('@HolonsBot add a task'), BOT)).toBe(true);
    expect(isAddressedToBot(mention('@holonsbot add a task'), BOT)).toBe(true);
    expect(
      isAddressedToBot(
        {
          text: 'and milk',
          reply_to_message: { from: { id: 999 } },
          from: { id: 7 },
        },
        BOT
      )
    ).toBe(true);
    expect(isAddressedToBot({ text: 'hello all', from: { id: 7 } }, BOT)).toBe(
      false
    );
    expect(
      isAddressedToBot(
        {
          text: '@OtherBot hi',
          entities: [{ type: 'mention', offset: 0, length: 9 }],
          from: { id: 7 },
        },
        BOT
      )
    ).toBe(false);
    expect(isAddressedToBot(mention('/task @HolonsBot fix'), BOT)).toBe(false);
    expect(
      isAddressedToBot(
        mention('@HolonsBot hi', { from: { id: 5, is_bot: true } }),
        BOT
      )
    ).toBe(false);
    expect(
      isAddressedToBot(
        {
          text: 'Holons do this',
          entities: [
            { type: 'text_mention', offset: 0, length: 6, user: { id: 999 } },
          ],
          from: { id: 7 },
        },
        BOT
      )
    ).toBe(true);
  });

  it('strips the mention', () => {
    expect(textWithoutBotMention(mention('@HolonsBot, add a task'), BOT)).toBe(
      'add a task'
    );
    expect(
      textWithoutBotMention(mention('please @HolonsBot add milk'), BOT)
    ).toBe('please add milk');
    expect(isCommandText('/premium@HolonsBot')).toBe(true);
    expect(isCommandText('/ not a command')).toBe(false);
  });
});

function fakeBot() {
  const handlers = { command: {}, on: {} };
  const telegram = {
    callApi: vi.fn(async () => 'https://t.me/$invoice'),
    sendMessage: vi.fn(async () => ({})),
    getChatMember: vi.fn(async () => ({ status: 'member' })),
  };
  return {
    telegram,
    handlers,
    command: (name, fn) => (handlers.command[name] = fn),
    on: (ev, fn) => (handlers.on[ev] = handlers.on[ev] ?? []).push(fn),
  };
}

function groupCtx(bot, text, extra = {}) {
  return {
    chat: { id: GROUP, type: 'supergroup', title: 'Orto' },
    from: { id: 7, first_name: 'Ada' },
    botInfo: BOT,
    message: { message_id: 55, ...mention(text), ...extra },
    telegram: bot.telegram,
    reply: vi.fn(async () => ({})),
    replyWithPhoto: vi.fn(async () => ({})),
    replyWithMediaGroup: vi.fn(async () => ({})),
    sendChatAction: vi.fn(async () => true),
  };
}

async function setup({ mode = 'required', judge } = {}) {
  const hs = createHoloSphere({
    appName: 'tg-premium-test',
    store: { adapter: 'memory' },
  });
  const signer = await billingSigner(
    createSecretCustody({ secret: 'tg-premium-secret' })
  );
  const bot = fakeBot();
  const premium = await new Premium(bot, hs, {
    env: {
      AI_PREMIUM: mode,
      PREMIUM_STARS: '300',
      DASHBOARD_ADDRESS: 'https://dash.example',
    },
    signer,
    authorities: [signer.pubkey],
    checker: createPremiumChecker(hs, {
      mode,
      authorities: [signer.pubkey],
      ttlMs: 0,
    }),
  }).init();
  const agent = {
    reply: vi.fn(async input => ({ text: `done: ${input.text}`, images: [] })),
  };
  const ai = await new AIChat(bot, hs, premium, {
    agent,
    memberPubkey: id => `pub-${id}`,
    judge: judge ?? null,
  }).init();
  return { hs, signer, bot, premium, ai, agent };
}

describe('AIChat', () => {
  it('without premium it offers the Stars subscription instead of the agent (once per window)', async () => {
    const t = await setup();
    const ctx = groupCtx(t.bot, '@HolonsBot add a task');
    expect(t.ai.isForMe(ctx)).toBe(true);
    await t.ai.handle(ctx);
    expect(t.agent.reply).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledTimes(1);
    const [text, extra] = ctx.reply.mock.calls[0];
    expect(text).toContain('AI premium (300 Stars a month)');
    const urls = extra.reply_markup.inline_keyboard.flat().map(b => b.url);
    expect(urls).toEqual([
      'https://t.me/$invoice',
      `https://dash.example/${GROUP}/premium`,
    ]);
    const invoice = t.bot.telegram.callApi.mock.calls[0];
    expect(invoice[0]).toBe('createInvoiceLink');
    expect(invoice[1]).toMatchObject({
      currency: 'XTR',
      payload: starsPayload(String(GROUP)),
      subscription_period: 2592000,
      prices: [{ amount: 300 }],
    });
    const again = groupCtx(t.bot, '@HolonsBot add a task');
    await t.ai.handle(again);
    expect(again.reply).not.toHaveBeenCalled();
  });

  it('takes a PDF sent to it (own or replied to) and leaves other files alone', async () => {
    const t = await setup({ mode: 'off' });
    const pdf = {
      file_id: 'f1',
      file_name: 'quote.pdf',
      mime_type: 'application/pdf',
      file_size: 900,
    };
    // This test bot has no media key: the member is told, the turn still runs.
    const own = groupCtx(t.bot, '', {
      text: undefined,
      entities: undefined,
      caption: '@HolonsBot keep this',
      caption_entities: [{ type: 'mention', offset: 0, length: 10 }],
      document: pdf,
    });
    expect(t.ai.isForMe(own)).toBe(true);
    await t.ai.handle(own);
    const replied = groupCtx(t.bot, '@HolonsBot keep that one', {
      reply_to_message: { document: pdf, from: { id: 8 } },
    });
    await t.ai.handle(replied);
    const sheet = groupCtx(t.bot, '@HolonsBot and this', {
      document: { ...pdf, mime_type: 'application/vnd.ms-excel' },
    });
    await t.ai.handle(sheet);
    expect(
      t.agent.reply.mock.calls.map(([input]) => [input.text, input.documents])
    ).toEqual([
      ['keep this', [{ failed: 'documents are not enabled on this bot' }]],
      ['keep that one', [{ failed: 'documents are not enabled on this bot' }]],
      ['and this', undefined],
    ]);
    // In a private chat a PDF alone is a message for the assistant.
    const dm = {
      chat: { id: 7, type: 'private' },
      from: { id: 7 },
      message: { document: pdf },
    };
    expect(t.ai.isPrivateForMe(dm)).toBe(true);
    expect(
      t.ai.isPrivateForMe({
        ...dm,
        message: { document: { mime_type: 'application/zip' } },
      })
    ).toBe(false);
  });

  it('tells a listening extension what is said in a group, whoever it is said to', async () => {
    const t = await setup({ mode: 'off' });
    const heard = [];
    t.ai.tools = { observe: h => heard.push(h) };
    // The assistant's own handler (other modules registered theirs before it).
    const onMessage = t.bot.handlers.on.message.at(-1);
    const next = vi.fn(async () => undefined);
    const plain = groupCtx(t.bot, 'we meet on thursday', {
      entities: undefined,
      date: 1797000000,
    });
    await onMessage(plain, next);
    await onMessage(
      groupCtx(t.bot, '/task@HolonsBot fix the gate', { entities: undefined }),
      next
    );
    await onMessage(
      { ...plain, from: { id: 5, is_bot: true, first_name: 'OtherBot' } },
      next
    );
    await onMessage({ ...plain, chat: { id: 7, type: 'private' } }, next);
    await onMessage(
      groupCtx(t.bot, '', {
        text: undefined,
        entities: undefined,
        caption: 'the new gate',
      }),
      next
    );
    expect(heard).toEqual([
      {
        platform: 'telegram',
        chatId: String(GROUP),
        holonId: String(GROUP),
        text: 'we meet on thursday',
        senderName: 'Ada',
        at: 1797000000000,
      },
      expect.objectContaining({ text: 'the new gate', senderName: 'Ada' }),
    ]);
    // Unaddressed messages still go on to the rest of the bot.
    expect(next).toHaveBeenCalledTimes(5);
    // An observer that throws does not break the bot.
    t.ai.tools = {
      observe: () => {
        throw new Error('boom');
      },
    };
    await expect(onMessage(plain, next)).resolves.toBeUndefined();
  });

  it('with premium it runs the agent as the sender, pinned to the group', async () => {
    const t = await setup();
    await t.premium.gate.grant(String(GROUP), 30, 'operator:test');
    const ctx = groupCtx(t.bot, '@HolonsBot add a task to fix the gate');
    await t.ai.handle(ctx);
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
    expect(t.agent.reply.mock.calls[0][0]).toMatchObject({
      chatId: String(GROUP),
      holonId: String(GROUP),
      holonName: 'Orto',
      actor: { id: 'pub-7', name: 'Ada', isAdmin: false },
      text: 'add a task to fix the gate',
    });
    expect(ctx.reply).toHaveBeenCalledWith(
      'done: add a task to fix the gate',
      expect.objectContaining({ reply_to_message_id: 55 })
    );
  });

  it('with AI_PREMIUM off every group gets the agent', async () => {
    const t = await setup({ mode: 'off' });
    await t.ai.handle(groupCtx(t.bot, '@HolonsBot hi there'));
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
  });

  it('in a private chat it answers everything, free, on the personal holon', async () => {
    const t = await setup(); // AI_PREMIUM=required: private chats stay free
    const ctx = {
      ...groupCtx(t.bot, 'what is on my list?', { entities: [] }),
      chat: { id: 7, type: 'private' },
    };
    expect(t.ai.isForMe(ctx)).toBe(false); // the group handler leaves it
    expect(t.ai.isPrivateForMe(ctx)).toBe(true);
    await t.ai.handle(ctx);
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
    const input = t.agent.reply.mock.calls[0][0];
    expect(input).toMatchObject({
      chatId: '7',
      holonId: '7',
      holonName: 'your personal holon',
      actor: { id: 'pub-7', isAdmin: true },
      text: 'what is on my list?',
    });
    expect(await input.stillMember()).toBe(true);
    // Commands and scenes keep theirs.
    expect(
      t.ai.isPrivateForMe({
        ...ctx,
        message: { ...ctx.message, text: '/start' },
      })
    ).toBe(false);
    expect(
      t.ai.isPrivateForMe({ ...ctx, scene: { current: { id: 'x' } } })
    ).toBe(false);
  });

  it('ignores scenes and plain group chatter', async () => {
    const t = await setup();
    expect(
      t.ai.isForMe({
        ...groupCtx(t.bot, '@HolonsBot hi'),
        chat: { id: 7, type: 'private' },
      })
    ).toBe(false);
    expect(
      t.ai.isForMe({
        ...groupCtx(t.bot, '@HolonsBot hi'),
        scene: { current: { id: 'x' } },
      })
    ).toBe(false);
    expect(
      t.ai.isForMe(groupCtx(t.bot, 'no mention here', { entities: [] }))
    ).toBe(false);
  });
});

describe('Premium (Stars)', () => {
  it('accepts only our invoices at pre-checkout', async () => {
    const t = await setup();
    const [handler] = t.bot.handlers.on.pre_checkout_query;
    const ok = {
      preCheckoutQuery: {
        currency: 'XTR',
        invoice_payload: starsPayload('-1'),
      },
      answerPreCheckoutQuery: vi.fn(async () => true),
    };
    await handler(ok);
    expect(ok.answerPreCheckoutQuery).toHaveBeenCalledWith(true, undefined);
    const bad = {
      preCheckoutQuery: { currency: 'XTR', invoice_payload: 'other' },
      answerPreCheckoutQuery: vi.fn(async () => true),
    };
    await handler(bad);
    expect(bad.answerPreCheckoutQuery.mock.calls[0][0]).toBe(false);
  });

  it('a successful payment grants the holon, once per charge, and tells the group', async () => {
    const t = await setup();
    const [onMessage] = t.bot.handlers.on.message;
    const paid = () => ({
      chat: { id: 7, type: 'private' },
      from: { id: 7, first_name: 'Ada' },
      reply: vi.fn(async () => ({})),
      message: {
        successful_payment: {
          currency: 'XTR',
          total_amount: 300,
          invoice_payload: starsPayload(String(GROUP)),
          telegram_payment_charge_id: 'charge-1',
          subscription_expiration_date:
            Math.floor(Date.now() / 1000) + 30 * 86400,
          is_recurring: true,
        },
      },
    });
    const first = paid();
    await onMessage(first, async () => {});
    expect(first.reply.mock.calls[0][0]).toContain('AI premium is on until');
    expect(t.bot.telegram.sendMessage).toHaveBeenCalledWith(
      String(GROUP),
      expect.stringContaining('Ada subscribed this group')
    );
    const status = await readPremium(t.hs, String(GROUP), [t.signer.pubkey]);
    expect(status.active).toBe(true);
    expect(status.grants).toHaveLength(1);
    // Telegram re-sends the update: still one grant.
    await onMessage(paid(), async () => {});
    expect(
      (await readPremium(t.hs, String(GROUP), [t.signer.pubkey])).grants
    ).toHaveLength(1);
    expect(await t.premium.gate.allowed(String(GROUP))).toBe(true);
  });

  it('joins the conversation without a mention only when the judge says so', async () => {
    const judge = vi.fn(async q => /what/.test(q.text));
    const t = await setup({ mode: 'off', judge });
    t.agent.reply.mockResolvedValue({ text: 'Bread and milk.', images: [] });
    const onMessage = t.bot.handlers.on.message.at(-1);
    const next = vi.fn(async () => undefined);
    const plain = text => groupCtx(t.bot, text, { entities: undefined, text });
    const settle = () => new Promise(r => setTimeout(r, 0));
    // Plain talk: nobody is asked, the bot goes on, nothing answered.
    await onMessage(plain('the gate is broken again'), next);
    await settle();
    expect(judge).not.toHaveBeenCalled();
    expect(t.agent.reply).not.toHaveBeenCalled();
    // Named in plain text and asked something: the agent answers, with the talk before it.
    await onMessage(plain('holons, what is on the list?'), next);
    await vi.waitFor(() => expect(t.agent.reply).toHaveBeenCalledTimes(1));
    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge.mock.calls[0][0]).toMatchObject({ reason: 'named' });
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
    expect(t.agent.reply.mock.calls[0][0]).toMatchObject({
      text: 'holons, what is on the list?',
      recent: [expect.objectContaining({ text: 'the gate is broken again' })],
    });
    // Right after its answer, a follow-up is judged; talk to each other stays theirs.
    await vi.waitFor(() =>
      expect(t.agent.reply.mock.results[0]?.type).toBe('return')
    );
    await settle();
    await onMessage(plain('ok thanks everyone'), next);
    await vi.waitFor(() => expect(judge).toHaveBeenCalledTimes(2));
    expect(judge.mock.calls[1][0]).toMatchObject({ reason: 'following' });
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('other messages pass through', async () => {
    const t = await setup();
    const [onMessage] = t.bot.handlers.on.message;
    const next = vi.fn(async () => {});
    await onMessage({ message: { text: 'hi' } }, next);
    expect(next).toHaveBeenCalled();
  });
});
