// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { startingQuests } from './starting.js';
import type { Quest } from './types.js';

const q = (over: Partial<Quest>): Quest => ({
  id: '1',
  title: 'Standup',
  status: 'ongoing',
  participants: [],
  ...over,
});

const since = new Date('2026-03-10T09:00:00.000Z');
const now = new Date('2026-03-10T09:01:00.000Z');

describe('startingQuests', () => {
  it('announces an open timed task or event whose start fell in (since, now]', () => {
    const got = startingQuests(
      [
        q({ id: 'a', when: '2026-03-10T09:00:30.000Z' }),
        q({ id: 'b', type: 'event', when: '2026-03-10T09:01:00.000Z' }),
        q({ id: 'edge', when: '2026-03-10T09:00:00.000Z' }), // == since: already past
        q({ id: 'later', when: '2026-03-10T09:02:00.000Z' }),
      ],
      since,
      now
    );
    expect(got.map(s => [s.id, s.kind, s.when])).toEqual([
      ['a', 'task', '2026-03-10T09:00:30.000Z'],
      ['b', 'event', '2026-03-10T09:01:00.000Z'],
    ]);
  });

  it('skips settled, untimed, non-task and id-less records', () => {
    const when = '2026-03-10T09:00:30.000Z';
    expect(
      startingQuests(
        [
          q({ id: 'c', when, status: 'completed' }),
          q({ id: 'x', when, status: 'cancelled' }),
          q({ id: 'd', when, _deleted: true }),
          q({ id: 'e', when: '2026-03-10' }), // all-day
          q({ id: 'f', when, type: 'offer' }),
          q({ id: 'g', when, type: 'idea' }),
          q({ id: undefined, when }),
          null,
        ],
        since,
        now
      )
    ).toEqual([]);
  });

  it('expands a recurring series and skips ticked-off occurrences', () => {
    const series = q({
      id: 's',
      when: '2026-03-03T09:00:30.000Z',
      frequency: 'weekly',
    });
    const got = startingQuests([series], since, now);
    expect(got.map(s => s.when)).toEqual(['2026-03-10T09:00:30.000Z']);
    expect(
      startingQuests(
        [{ ...series, completedOccurrences: ['2026-03-10T09:00:30.000Z'] }],
        since,
        now
      )
    ).toEqual([]);
  });

  it('an empty or inverted window yields nothing', () => {
    expect(startingQuests([q({ when: '2026-03-10T09:00:30.000Z' })], now, now)).toEqual([]);
    expect(startingQuests([q({ when: '2026-03-10T09:00:30.000Z' })], now, since)).toEqual([]);
  });
});
