// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { CALENDAR_TIME_KIND, calendarCodec, isCalendarLinked } from './calendar.js';
import type { ProjectionCtx } from '../types.js';

const HOLON = 'test-holon';
const ctx: ProjectionCtx = {
  appName: 'HolonsTest',
  holonPubkey: 'a'.repeat(64),
  now: () => 1_800_000_000,
};

const calendarLink = {
  v: 1,
  scope: 'sealed',
  key: 'c1:0123456789abcdef0123456789abcdef',
  keys: ['c1:0123456789abcdef0123456789abcdef'],
  start: '2026-12-07T09:30:00.000Z',
  allDay: false,
};

const meeting = {
  id: 'q-1',
  type: 'event',
  title: 'Weekly sync',
  when: '2026-12-07T09:30:00.000Z',
  ends: '2026-12-07T10:00:00.000Z',
  participants: [{ id: 7, first_name: 'Ada' }],
};

describe('calendar codec: events shared from a person\'s own calendar', () => {
  for (const lens of ['quests', 'events'] as const) {
    it(`does not project a ${lens} record with a calendarLink`, () => {
      expect(calendarCodec(lens).project(HOLON, { ...meeting, calendarLink }, ctx)).toBeNull();
    });

    it(`still projects the same ${lens} record without one`, () => {
      const out = calendarCodec(lens).project(HOLON, meeting, ctx);
      expect(out?.primary.kind).toBe(CALENDAR_TIME_KIND);
      expect(out?.companions?.length).toBe(1);
    });
  }

  it('skips a linked record of any type, classifieds and appreciations included', () => {
    const codec = calendarCodec('quests');
    const need = { id: 'n-1', type: 'need', title: 'Ladder', status: 'requested', calendarLink };
    expect(codec.project(HOLON, need, ctx)).toBeNull();
    expect(codec.project(HOLON, { ...meeting, appreciation: [{ id: 7 }], calendarLink }, ctx)).toBeNull();
  });

  it('only an object counts as a link', () => {
    expect(isCalendarLinked({ calendarLink })).toBe(true);
    expect(isCalendarLinked({ calendarLink: {} })).toBe(true);
    expect(isCalendarLinked({ calendarLink: null })).toBe(false);
    expect(isCalendarLinked({ calendarLink: 'c1:abc' })).toBe(false);
    expect(isCalendarLinked({})).toBe(false);
    expect(isCalendarLinked(null)).toBe(false);
    expect(calendarCodec('quests').project(HOLON, { ...meeting, calendarLink: null }, ctx)).not.toBeNull();
  });
});
