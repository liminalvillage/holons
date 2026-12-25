// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Someone can be on a card under a key they linked (they joined from a screen
// signed in with it). In the chat they press as their Telegram id: the bot has
// to see that it is them.

import { describe, expect, it, vi } from 'vitest';
import Quests from '../src/Quests.js';

const HOLON = '-100200';
const KEY = 'a'.repeat(64);
const PROVIDER = 'f'.repeat(64);
const ada = { id: 7, first_name: 'Ada' };

/** The handlers on a bare instance: the card in, the card handed to the save out. */
function pressing(card) {
  const quests = Object.create(Quests.prototype);
  const saved = [];
  const db = {
    get: async (_holon, lens) =>
      lens === 'quests'
        ? JSON.parse(JSON.stringify(card))
        : { id: HOLON, identityProviders: [PROVIDER] },
    getAllGlobal: async () => [
      {
        provider: PROVIDER,
        identifier: 'telegram:7',
        pubkeys: [KEY],
        createdAt: 1,
        eventId: 'e',
      },
    ],
    forHolon: async () => db,
  };
  Object.assign(quests, {
    db,
    questOperationQueues: new Map(),
    getLanguage: async () => 'en',
    updateMessage: vi.fn(async (_ctx, quest, _lng, opts) =>
      saved.push({ quest, opts })
    ),
    removeTelegramHologramMessage: vi.fn(async () => {}),
  });
  const ctx = {
    match: ['', `${HOLON}_q1`],
    callbackQuery: {
      data: '',
      from: ada,
      message: { message_id: 1, chat: { id: Number(HOLON) } },
    },
    from: ada,
    answerCbQuery: vi.fn(async () => {}),
  };
  return { quests, ctx, saved };
}
const card = over => ({
  id: 'q1',
  title: 'Sweep the plaza',
  status: 'ongoing',
  initiator: { id: 9 },
  participants: [],
  appreciation: [],
  timeTracking: {},
  ...over,
});

describe('a member listed by a key they linked', () => {
  it('leaves the task when they press Join in the chat', async () => {
    const { quests, ctx, saved } = pressing(
      card({ participants: [{ id: KEY }, { id: 9 }] })
    );
    await quests.join(ctx);
    expect(saved[0].quest.participants).toEqual([{ id: 9 }]);
    expect(saved[0].opts.interactingUser).toBeNull();
    expect(quests.removeTelegramHologramMessage).toHaveBeenCalledOnce();
  });

  it('joins once, as themselves, when they are not on it', async () => {
    const { quests, ctx, saved } = pressing(
      card({ appreciation: [{ id: KEY }] })
    );
    await quests.join(ctx);
    expect(saved[0].quest.participants).toEqual([ada]);
    expect(saved[0].quest.appreciation).toEqual([]);
    expect(saved[0].opts.interactingUser).toEqual(ada);
  });

  it('is not listed again when they log time', async () => {
    const { quests, ctx, saved } = pressing(
      card({ participants: [{ id: KEY }] })
    );
    await quests.addTime(ctx, 1);
    expect(saved[0].quest.participants).toEqual([{ id: KEY }]);
    expect(saved[0].quest.timeTracking).toEqual({ 7: 1 });
  });

  it('goes with their last hour, and cannot take back more than they logged', async () => {
    const { quests, ctx, saved } = pressing(
      card({ participants: [{ id: KEY }, { id: 9 }], timeTracking: { 7: 1 } })
    );
    await quests.subtractTime(ctx, 2);
    expect(saved).toEqual([]);
    await quests.subtractTime(ctx, 1);
    expect(saved[0].quest.participants).toEqual([{ id: 9 }]);
    expect(saved[0].quest.timeTracking).toEqual({ 7: 0 });
  });

  it('is ticked in the participant menu, and unticking takes them off', async () => {
    const { quests, ctx } = pressing(
      card({ participants: [{ id: KEY }, { id: 9 }] })
    );
    const put = vi.fn(async () => true);
    Object.assign(quests.db, { put });
    Object.assign(quests, {
      getUsers: async () => [ada],
      refreshParticipantView: async () => {},
    });
    ctx.telegram = { editMessageText: vi.fn(async () => {}) };

    const listed = card({ participants: [{ id: KEY }] });
    await quests.showParticipantSelection(ctx, HOLON, 'q1', listed, 'en');
    const keyboard = ctx.telegram.editMessageText.mock.calls[0][4];
    expect(keyboard.reply_markup.inline_keyboard[0][0].text).toMatch(/^✅/);

    ctx.callbackQuery.data = 'toggle_quest_participant:q1_7';
    await quests.handleToggleParticipant(ctx);
    expect(put.mock.calls[0][2].participants).toEqual([{ id: 9 }]);
  });
});
