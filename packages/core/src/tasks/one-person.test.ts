// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';
import { createHoloSphere } from '../holosphere/factory.js';
import { attachOnePerson, hasOnePerson, listPeopleOnce } from './one-person.js';
import { addParticipant, hasAppreciation, hasParticipant, toggleAppreciation, toggleParticipant } from './participants.js';
import type { Quest } from './types.js';

const KEY = 'a'.repeat(64);
const KEY2 = 'b'.repeat(64);
const STRANGER = 'c'.repeat(64);
const ADA = { id: 7, username: 'ada', first_name: 'Ada' };
const GROUP = '-100200';
const personOf = (id: string) => (id === KEY || id === KEY2 ? '7' : id);

const card = (over: Partial<Quest> = {}): Quest => ({ id: 'q1', title: 'Sweep the plaza', status: 'ongoing', participants: [], ...over });

describe('listPeopleOnce', () => {
  it('keeps the entry under the person’s id, whichever came first', () => {
    expect(listPeopleOnce(card({ participants: [ADA, { id: KEY, firstName: 'Ada' }] as any }), personOf)).toEqual({ participants: [ADA] });
    // …in the place the person already had.
    expect(listPeopleOnce(card({ participants: [{ id: KEY }, { id: 9 }, ADA] }), personOf)).toEqual({ participants: [ADA, { id: 9 }] });
  });

  it('folds one id written as a number and as text, and two keys of one person', () => {
    expect(listPeopleOnce(card({ participants: [{ id: '7' }, ADA] }), personOf)).toEqual({ participants: [ADA] });
    expect(listPeopleOnce(card({ participants: [{ id: KEY }, { id: KEY2 }] }), personOf)).toEqual({ participants: [{ id: KEY }] });
  });

  it('does the same for hosts and appreciation', () => {
    const out = listPeopleOnce(card({ type: 'event', hosts: [{ id: KEY }, ADA], appreciation: [ADA, { id: KEY }] }), personOf);
    expect(out).toEqual({ hosts: [ADA], appreciation: [ADA] });
  });

  it('carries the hours logged under the dropped id over to the person', () => {
    const out = listPeopleOnce(card({ participants: [ADA, { id: KEY }], timeTracking: { 7: 1.5, [KEY]: 2, 9: 1 } }), personOf);
    expect(out).toEqual({ participants: [ADA], timeTracking: { 7: 3.5, 9: 1 } });
  });

  it('has nothing to say when everyone is there once', () => {
    expect(listPeopleOnce(card({ participants: [ADA, { id: STRANGER }] }), personOf)).toBeNull();
    // A person listed only by a key keeps the entry they made.
    expect(listPeopleOnce(card({ participants: [{ id: KEY }] }), personOf)).toBeNull();
    expect(listPeopleOnce(card({ participants: undefined as any }), personOf)).toBeNull();
    // Entries without an id are not one another.
    expect(listPeopleOnce(card({ participants: [{ username: 'x' }, { username: 'y' }] as any }), personOf)).toBeNull();
  });
});

describe('attachOnePerson', () => {
  const link = { id: 'p:telegram:7', provider: 'f'.repeat(64), identifier: 'telegram:7', pubkeys: [KEY], createdAt: 1, eventId: 'e1' };
  const hostOf = (settings: unknown = { id: GROUP, identityProviders: [link.provider] }) => {
    const puts: any[] = [];
    const host = {
      puts,
      getAllGlobal: vi.fn(async () => [link]),
      get: vi.fn(async (_h: string, lens: string) => (lens === 'settings' ? settings : null)),
      isHologram: (d: any) => typeof d?.soul === 'string',
      put: vi.fn(async (_h: any, _l: any, data: any) => { puts.push(structuredClone(data)); return true; }),
    };
    return attachOnePerson(host as any) as unknown as typeof host;
  };

  it('is attached by the factory, once', () => {
    const hs = createHoloSphere({ appName: 'one-person', store: { adapter: 'memory' } });
    expect(hasOnePerson(hs)).toBe(true);
    const put = hs.put;
    attachOnePerson(hs as any);
    expect(hs.put).toBe(put);
  });

  it('saves someone who joins under their own key once, on a card that lists them by id', async () => {
    const host = hostOf();
    const joined = addParticipant(card({ participants: [ADA] }), { id: KEY, firstName: 'Ada' } as any);
    expect(joined.participants).toHaveLength(2);
    await host.put(GROUP, 'quests', joined);
    expect(host.puts[0].participants).toEqual([ADA]);
    // The caller's record says what was saved.
    expect(joined.participants).toEqual([ADA]);
  });

  it('takes nobody off a card on the word of a provider its holon does not name', async () => {
    const host = hostOf({ id: GROUP });
    await host.put(GROUP, 'quests', card({ participants: [ADA, { id: KEY }] }));
    expect(host.puts[0].participants).toEqual([ADA, { id: KEY }]);
  });

  it('asks the directory only when a card could list someone twice', async () => {
    const host = hostOf();
    await host.put(GROUP, 'quests', card({ participants: [ADA, { id: 9 }] }));
    await host.put(GROUP, 'quests', card({ participants: [{ id: KEY }] }));
    await host.put(GROUP, 'quests', card());
    expect(host.getAllGlobal).not.toHaveBeenCalled();
    expect(host.puts).toHaveLength(3);
  });

  it('leaves other lenses, pointers, tombstones and federated copies alone', async () => {
    const host = hostOf();
    const twice = () => ({ ...card({ participants: [ADA, { id: KEY }] }) }) as any;
    await host.put(GROUP, 'library', twice());
    await host.put(GROUP, 'quests', { ...twice(), soul: 'app/h/quests/q1' });
    await host.put(GROUP, 'quests', { ...twice(), _deleted: true });
    await (host.put as any)(GROUP, 'quests', twice(), null, { preserveFederationMeta: true });
    expect(host.puts.every((p) => p.participants.length === 2)).toBe(true);
  });

  it('mirrors and accounts the card as saved: the key gets neither', async () => {
    const hs = createHoloSphere({ appName: 'one-person', store: { adapter: 'memory' } }) as any;
    await hs.put(GROUP, 'quests', card({ participants: [{ id: '7' }, ADA] }));
    expect((await hs.get(GROUP, 'quests', 'q1')).participants).toEqual([ADA]);
    const events = await hs.getAll(GROUP, 'rea_events');
    expect(events.filter((e: any) => e.eventType === 'quest:joined')).toHaveLength(1);
  });
});

describe('a person known by several ids', () => {
  const ids = [KEY, '7'];
  const me = { id: KEY };

  it('is on the card whichever id lists them', () => {
    expect(hasParticipant(card({ participants: [ADA] }), ids)).toBe(true);
    expect(hasParticipant(card({ participants: [ADA] }), KEY)).toBe(false);
    expect(hasAppreciation(card({ appreciation: [ADA] }), ids)).toBe(true);
  });

  it('leaves, not joins again, and joins under the id they act with', () => {
    expect(toggleParticipant(card({ participants: [ADA, { id: 9 }] }), me, ids).participants).toEqual([{ id: 9 }]);
    expect(toggleParticipant(card(), me, ids).participants).toEqual([me]);
    expect(addParticipant(card({ participants: [ADA] }), me, ids).participants).toEqual([ADA]);
  });

  it('takes part or appreciates, never both', () => {
    const joined = toggleParticipant(card({ appreciation: [ADA] }), me, ids);
    expect([joined.participants, joined.appreciation]).toEqual([[me], []]);
    const thanked = toggleAppreciation(card({ participants: [ADA] }), me, ids);
    expect([thanked.participants, thanked.appreciation]).toEqual([[], [me]]);
    expect(toggleAppreciation(card({ appreciation: [ADA] }), me, ids).appreciation).toEqual([]);
  });
});
