// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';
import {
  appreciateCard,
  joinCard,
  leaveCard,
  logTimeOnCard,
  mayCompleteCard,
  takesPart,
  toggleAppreciate,
  toggleJoin,
  unappreciateCard,
} from './take-part.js';
import type { Quest } from './types.js';

const KEY = 'a'.repeat(64);
const STRANGER = 'c'.repeat(64);
const PROVIDER = 'f'.repeat(64);
const GROUP = '-100200';
const ADA = { id: 7, first_name: 'Ada' };
const BEN = { id: 9, first_name: 'Ben' };

/** A holon that trusts the provider who says key `a…` and Telegram id 7 are one person. */
const holon = (trusted: string[] = [PROVIDER]) => ({
  getAllGlobal: vi.fn(async () => [
    { provider: PROVIDER, identifier: 'telegram:7', pubkeys: [KEY], createdAt: 1, eventId: 'e' },
  ]),
  get: vi.fn(async (h: string, lens: string) => (lens === 'settings' && h === GROUP ? { id: h, identityProviders: trusted } : null)),
});

const card = (over: Partial<Quest> = {}): Quest => ({
  id: 'q1',
  title: 'Sweep the plaza',
  status: 'ongoing',
  initiator: BEN,
  participants: [],
  ...over,
});

describe('joining and leaving', () => {
  it('knows someone listed by a key when they act by their Telegram id, and the other way round', async () => {
    const byKey = card({ participants: [BEN, { id: KEY }] });
    expect(await joinCard(holon(), GROUP, byKey, ADA)).toEqual({ quest: byKey, on: true, changed: false });
    const left = await leaveCard(holon(), GROUP, byKey, ADA);
    expect(left).toMatchObject({ on: false, changed: true });
    expect(left.quest.participants).toEqual([BEN]);

    const byId = card({ participants: [ADA] });
    expect((await toggleJoin(holon(), GROUP, byId, { id: KEY })).quest.participants).toEqual([]);
    // The card handed in is left as it was.
    expect(byId.participants).toEqual([ADA]);
  });

  it('joins as the person who pressed, and takes back their thanks', async () => {
    const out = await joinCard(holon(), GROUP, card({ appreciation: [{ id: KEY }, BEN] }), ADA);
    expect(out).toMatchObject({ on: true, changed: true });
    expect(out.quest.participants).toEqual([ADA]);
    expect(out.quest.appreciation).toEqual([BEN]);
  });

  it('leaving a card one is not on changes nothing', async () => {
    const quest = card({ participants: [BEN], appreciation: [ADA] });
    expect(await leaveCard(holon(), GROUP, quest, ADA)).toEqual({ quest, on: false, changed: false });
  });

  it('takes a card without lists, or with a list off the wire as text', async () => {
    expect((await toggleJoin(holon(), GROUP, card({ participants: undefined as any }), ADA)).quest.participants).toEqual([ADA]);
    const text = card({ participants: JSON.stringify([{ id: KEY }]) as any });
    expect((await leaveCard(holon(), GROUP, text, ADA)).quest.participants).toEqual([]);
  });

  it('never lists an entry without an id', async () => {
    const quest = card();
    expect(await joinCard(holon(), GROUP, quest, { username: 'nobody' })).toEqual({ quest, on: false, changed: false });
    expect(await toggleJoin(holon(), GROUP, quest, { username: 'nobody' })).toEqual({ quest, on: false, changed: false });
  });

  it('believes only a provider the card’s holon trusts', async () => {
    const byKey = card({ participants: [{ id: KEY }] });
    for (const [host, where] of [[holon([]), GROUP], [holon(), '-999']] as const) {
      const out = await leaveCard(host, where, byKey, ADA);
      expect(out).toEqual({ quest: byKey, on: false, changed: false });
    }
    expect((await leaveCard(holon(), GROUP, card({ participants: [{ id: STRANGER }] }), ADA)).changed).toBe(false);
  });
});

describe('appreciating', () => {
  it('finds the person under any id, and a thanker stops being a doer', async () => {
    const thanked = card({ appreciation: [{ id: KEY }] });
    expect((await appreciateCard(holon(), GROUP, thanked, ADA)).changed).toBe(false);
    expect((await unappreciateCard(holon(), GROUP, thanked, ADA)).quest.appreciation).toEqual([]);
    expect(await toggleAppreciate(holon(), GROUP, thanked, ADA)).toMatchObject({ on: false, changed: true });

    const doing = await appreciateCard(holon(), GROUP, card({ participants: [{ id: KEY }, BEN] }), ADA);
    expect(doing.quest).toMatchObject({ participants: [BEN], appreciation: [ADA] });
  });

  it('taking thanks back leaves the participants alone', async () => {
    const both = card({ participants: [ADA], appreciation: [ADA] });
    expect((await unappreciateCard(holon(), GROUP, both, ADA)).quest).toMatchObject({ participants: [ADA], appreciation: [] });
  });
});

describe('what a person may do on a card that lists them by another id', () => {
  it('complete it: as participant, initiator or host', async () => {
    expect(await takesPart(holon(), GROUP, card({ participants: [{ id: KEY }] }), 7)).toBe(true);
    expect(await mayCompleteCard(holon(), GROUP, card({ participants: [{ id: KEY }] }), 7)).toBe(true);
    expect(await mayCompleteCard(holon(), GROUP, card({ initiator: { id: KEY } }), 7)).toBe(true);
    expect(await mayCompleteCard(holon(), GROUP, card({ type: 'event', hosts: [{ id: KEY }] }), 7)).toBe(true);
    expect(await mayCompleteCard(holon(), GROUP, card({ participants: [{ id: STRANGER }] }), 7)).toBe(false);
  });

  it('log hours without being listed again, and go when none are left', async () => {
    const logged = await logTimeOnCard(holon(), GROUP, card({ participants: [{ id: KEY }] }), ADA, 1);
    expect(logged).toMatchObject({ ok: true, logged: 1, task: { participants: [{ id: KEY }], timeTracking: { 7: 1 } } });
    const undone = await logTimeOnCard(holon(), GROUP, (logged as { task: Quest }).task, ADA, -1);
    expect(undone).toMatchObject({ ok: true, logged: 0, task: { participants: [] } });
    // The one who started it stays, under whichever id they started it.
    const own = card({ initiator: { id: KEY }, participants: [{ id: KEY }], timeTracking: { 7: 1 } });
    expect(await logTimeOnCard(holon(), GROUP, own, ADA, -1)).toMatchObject({ task: { participants: [{ id: KEY }] } });
  });
});
