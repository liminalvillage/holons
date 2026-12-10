// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { calendarBoard, personName, rolesBoard, taskBoard } from './index.js';

describe('boards', () => {
  const ROME = 'Europe/Rome';
  /** A wall-clock moment in Rome (winter, +01:00) as a board clock. */
  const at = (local: string) => ({ now: new Date(`${local}+01:00`), timeZone: ROME });
  const items = [
    { id: '1', title: 'Fix the gate', status: 'ongoing', participants: [{ id: 'a', first_name: 'Ada' }], created: '2026-01-02' },
    { id: '2', title: 'Old', status: 'completed', created: '2026-01-01' },
    { id: '3', title: 'Paint', created: '2026-01-01', orderIndex: 0 },
    { id: '4', title: 'Bike', type: 'offer' },
    { id: '5', title: 'Meeting', type: 'event', when: '2026-11-30T17:00:00.000Z', participants: [{ id: 'a' }, { id: 'b' }] },
    { id: '6', title: 'Past', type: 'event', when: '2026-11-01T17:00:00.000Z' },
    { id: '7', title: 'Far', type: 'event', when: '2027-03-01T17:00:00.000Z' },
    { id: '8', title: 'Due', when: '2026-12-01T08:00:00.000Z' },
    { id: '9', title: 'Gone', _deleted: true },
    // Started at 09:00 this morning: still today's, on both boards.
    { id: '10', title: 'Breakfast', type: 'event', when: '2026-11-29T08:00:00.000Z' },
  ];

  it('task board: the wall core places — open tasks and events still to come', () => {
    const { rows } = taskBoard(items, at('2026-11-29T12:00'));
    expect(rows.map((r) => r.id)).toEqual(['3', '5', '7', '8', '10', '1']);
    expect(rows.find((r) => r.id === '1')).toMatchObject({ people: ['Ada'], kind: 'task' });
    expect(rows.find((r) => r.id === '10')).toMatchObject({ kind: 'event', due: '2026-11-29T09:00' });
    expect(taskBoard(items, at('2026-11-29T12:00'), 1).more).toBe(5);
    // Once the day is over, the morning's event leaves the wall.
    expect(taskBoard(items, at('2026-11-30T00:10')).rows.map((r) => r.id)).not.toContain('10');
  });

  it('calendar board: from today, an event that began this morning included', () => {
    const { rows } = calendarBoard(items, at('2026-11-29T12:00'), 14);
    expect(rows.map((r) => r.id)).toEqual(['10', '5', '8']);
    expect(rows[1]).toMatchObject({ title: 'Meeting', people: 2, when: '2026-11-30T18:00' });
    expect(calendarBoard(items, at('2026-11-30T00:10'), 14).rows.map((r) => r.id)).toEqual(['5', '8']);
  });

  it('calendar board: days are the group\'s, not the server\'s', () => {
    // 23:30 UTC on the 29th is 00:30 on the 30th in Rome.
    const late = { id: 'l', title: 'Late', type: 'event', when: '2026-11-29T23:30:00.000Z' };
    expect(calendarBoard([late], at('2026-11-30T10:00'), 14).rows).toMatchObject([{ id: 'l', when: '2026-11-30T00:30' }]);
    expect(calendarBoard([late], { now: new Date('2026-11-30T10:00:00Z'), timeZone: 'UTC' }, 14).rows).toEqual([]);
  });

  it('a zone-less (bot-written) time is already the group\'s wall clock', () => {
    const naive = { id: 'n', title: 'Choir', type: 'event', when: '2026-11-30T00:30' };
    for (const timeZone of [ROME, 'UTC', 'America/New_York'])
      expect(calendarBoard([naive], { now: new Date('2026-11-29T12:00:00Z'), timeZone }, 14).rows).toMatchObject([{ when: '2026-11-30T00:30' }]);
  });

  it('calendar board: a recurring task shows each repeat still to do', () => {
    const weekly = { id: 'w', title: 'Bins out', type: 'task', status: 'ongoing', when: '2026-11-01', frequency: 'weekly', completedOccurrences: ['2026-12-06'] };
    const { rows } = calendarBoard([weekly, ...items], at('2026-11-29T12:00'), 14);
    // Started weeks ago: the repeats inside the window show, the ticked one does not.
    expect(rows.filter((r) => r.id === 'w').map((r) => r.when)).toEqual(['2026-11-29', '2026-12-13']);
    expect(calendarBoard([weekly], at('2026-12-07T00:00'), 14).rows.map((r) => r.when)).toEqual(['2026-12-13', '2026-12-20']);
    // An all-day one of today is still ahead at noon, gone the next day.
    const today = { id: 't', title: 'Market', type: 'event', status: 'ongoing', when: '2026-11-29' };
    expect(calendarBoard([today], at('2026-11-29T12:00'), 14).rows.map((r) => r.id)).toEqual(['t']);
    expect(calendarBoard([today], at('2026-11-30T00:10'), 14).rows).toEqual([]);
  });

  it('roles board: holders by name', () => {
    const { rows } = rolesBoard([{ id: 'r', title: 'Cook', participants: [{ id: 'x', username: 'zed' }, 'bea'] }, { id: 's', title: 'Bins', participants: [] }]);
    expect(rows).toEqual([
      { id: 's', title: 'Bins', holders: [] },
      { id: 'r', title: 'Cook', holders: ['zed', 'bea'] },
    ]);
  });

  it('names people however they were stored', () => {
    expect(personName({ first_name: 'Ada', last_name: 'L' })).toBe('Ada L');
    expect(personName('bea')).toBe('bea');
    expect(personName({ id: 'abcdef1234' })).toBe('#abcdef');
  });
});
