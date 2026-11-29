// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { desiredRoster, findParticipant, planKeyMigration, rosterRole, rosterSyncOptions, type ChatParticipant } from './index.js';

const alice: ChatParticipant = { id: '111@lid', aliases: ['393330000001'], name: 'Alice', admin: true };
const bob: ChatParticipant = { id: '222@lid', name: 'Bob' };
const people = [alice, bob];

describe('roster', () => {
  it('chat admins are holon admins', () => {
    expect(rosterRole(alice)).toBe('admin');
    expect(rosterRole(bob)).toBe('member');
  });

  it('finds a sender by any of their ids', () => {
    expect(findParticipant(people, ['393330000001'])).toBe(alice);
    expect(findParticipant(people, [null, '222@lid'])).toBe(bob);
  });

  it('a sender not in the chat is nobody', () => {
    expect(findParticipant(people, ['999@lid'])).toBeNull();
    expect(findParticipant(people, [])).toBeNull();
    expect(findParticipant(people, [undefined, ''])).toBeNull();
  });

  it('maps participants to keyed roles, skipping excluded and underivable keys', () => {
    const keys: Record<string, string> = { '111@lid': 'AA', '222@lid': 'bb' };
    const roster = desiredRoster([...people, { id: 'nokey' }], (p) => keys[p.id] ?? null, ['BB']);
    expect(roster).toEqual(new Map([['aa', 'admin']]));
  });

  it('two ids for one key keep the admin role', () => {
    const roster = desiredRoster([{ id: 'x' }, { id: 'y', admin: true }, { id: 'z' }], () => 'k');
    expect(roster.get('k')).toBe('admin');
  });

  it('never prunes; founds only holons the bot created', () => {
    expect(rosterSyncOptions('created')).toEqual({ prune: false, founding: true });
    expect(rosterSyncOptions('linked')).toEqual({ prune: false, founding: false });
  });
});

describe('key migration (phone-number key → LID key)', () => {
  it('moves a seated old key to the new key with its role', () => {
    const plan = planKeyMigration(new Map([['old', 'admin']]), [{ from: 'OLD', to: 'new' }]);
    expect(plan.seat).toEqual(new Map([['new', 'admin']]));
    expect(plan.unseat).toEqual(['old']);
  });

  it('keeps an already seated new key, raising it to admin when the old one was', () => {
    const plan = planKeyMigration(new Map([['old', 'admin'], ['new', 'member']]), [{ from: 'old', to: 'new' }]);
    expect(plan.seat).toEqual(new Map([['new', 'admin']]));
    expect(plan.unseat).toEqual(['old']);
    const same = planKeyMigration(new Map([['old', 'member'], ['new', 'member']]), [{ from: 'old', to: 'new' }]);
    expect(same.seat.size).toBe(0);
    expect(same.unseat).toEqual(['old']);
  });

  it('is idempotent and never touches excluded keys', () => {
    expect(planKeyMigration(new Map([['new', 'member']]), [{ from: 'old', to: 'new' }])).toEqual({ seat: new Map(), unseat: [] });
    expect(planKeyMigration(new Map([['bot', 'admin']]), [{ from: 'bot', to: 'x' }], ['BOT'])).toEqual({ seat: new Map(), unseat: [] });
    expect(planKeyMigration(new Map([['a', 'member']]), [{ from: 'a', to: 'a' }])).toEqual({ seat: new Map(), unseat: [] });
  });
});
