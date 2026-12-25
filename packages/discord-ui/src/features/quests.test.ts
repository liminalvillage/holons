// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The buttons under a card, pressed by someone the card lists under a key
// they linked: core finds them, so they leave, and may complete it.
import { describe, expect, it, vi } from 'vitest';
import type { Quest } from '@holons/core/tasks';
import { questsFeature } from './quests.js';

const KEY = 'a'.repeat(64);
const PROVIDER = 'f'.repeat(64);
const HOLON = '-100200';

function pressing(action: string, card: Partial<Quest>) {
  const saved: Quest[] = [];
  const quest = {
    id: 'q1',
    title: 'Sweep the plaza',
    status: 'ongoing',
    initiator: { id: '9', username: 'ben' },
    ...card,
  };
  const holosphere = {
    get: async (_holon: string, lens: string) =>
      lens === 'quests'
        ? structuredClone(quest)
        : { id: HOLON, identityProviders: [PROVIDER] },
    getAll: async () => [],
    getAllGlobal: async () => [
      {
        provider: PROVIDER,
        identifier: 'discord:7',
        pubkeys: [KEY],
        createdAt: 1,
        eventId: 'e',
      },
    ],
    put: async (_holon: string, _lens: string, record: Quest) => {
      saved.push(record);
      return true;
    },
  };
  const interaction = {
    user: { id: '7', username: 'ada' },
    deferUpdate: vi.fn(async () => {}),
    editReply: vi.fn(async () => {}),
    followUp: vi.fn(async () => {}),
  };
  const press = () =>
    questsFeature.handleComponent!(
      interaction as never,
      { feature: 'quests', action, args: ['q1'] } as never,
      { holonId: HOLON, holosphere } as never
    );
  return { press, saved, interaction };
}

describe('a member the card lists by a key they linked', () => {
  it('leaves when they press Join', async () => {
    const { press, saved } = pressing('toggle', {
      participants: [{ id: KEY }, { id: '9' }],
    });
    await press();
    expect(saved[0].participants).toEqual([{ id: '9' }]);
  });

  it('takes back their thanks when they press Appreciate again', async () => {
    const { press, saved } = pressing('appreciate', {
      appreciation: [{ id: KEY }],
    });
    await press();
    expect(saved[0].appreciation).toEqual([]);
  });

  it('may complete it, and a stranger may not', async () => {
    const mine = pressing('complete', { participants: [{ id: KEY }] });
    await mine.press();
    expect(mine.saved[0].status).toBe('completed');

    const theirs = pressing('complete', { participants: [{ id: '9' }] });
    await theirs.press();
    expect(theirs.saved).toEqual([]);
    expect(theirs.interaction.followUp).toHaveBeenCalledOnce();
  });
});
