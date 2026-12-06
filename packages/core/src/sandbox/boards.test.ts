// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { calendarBoard, personName, rolesBoard, taskBoard } from './index.js';

describe('boards', () => {
  const items = [
    { id: '1', title: 'Fix the gate', status: 'ongoing', participants: [{ id: 'a', first_name: 'Ada' }], created: '2026-01-02' },
    { id: '2', title: 'Old', status: 'completed', created: '2026-01-01' },
    { id: '3', title: 'Paint', created: '2026-01-01', orderIndex: 0 },
    { id: '4', title: 'Bike', type: 'offer' },
    { id: '5', title: 'Meeting', type: 'event', when: '2026-11-30T18:00', participants: [{ id: 'a' }, { id: 'b' }] },
    { id: '6', title: 'Past', type: 'event', when: '2026-11-01T18:00' },
    { id: '7', title: 'Far', type: 'event', when: '2027-03-01T18:00' },
    { id: '8', title: 'Due', when: '2026-12-01T09:00' },
    { id: '9', title: 'Gone', _deleted: true },
  ];

  it('task board: open tasks only, ordered', () => {
    const { rows } = taskBoard(items);
    expect(rows.map((r) => r.id)).toEqual(['3', '8', '1']);
    expect(rows.find((r) => r.id === '1')?.people).toEqual(['Ada']);
    expect(taskBoard(items, 1).more).toBe(2);
  });

  it('calendar board: dated tasks and events in the window', () => {
    const { rows } = calendarBoard(items, '2026-11-29T12:00', 14);
    expect(rows.map((r) => r.id)).toEqual(['5', '8']);
    expect(rows[0]).toMatchObject({ title: 'Meeting', people: 2 });
  });

  it('calendar board: a recurring task shows each repeat still to do', () => {
    const weekly = { id: 'w', title: 'Bins out', type: 'task', status: 'ongoing', when: '2026-11-01', frequency: 'weekly', completedOccurrences: ['2026-12-06'] };
    const { rows } = calendarBoard([weekly, ...items], '2026-11-29T12:00', 14);
    // Started weeks ago: the repeats inside the window show, the ticked one does not.
    expect(rows.filter((r) => r.id === 'w').map((r) => r.when)).toEqual(['2026-11-29', '2026-12-13']);
    expect(calendarBoard([weekly], '2026-12-07T00:00', 14).rows.map((r) => r.when)).toEqual(['2026-12-13', '2026-12-20']);
    // One-offs are unchanged; an all-day one of today is still ahead at noon.
    expect(rows.filter((r) => r.id !== 'w').map((r) => r.id)).toEqual(['5', '8']);
    const today = { id: 't', title: 'Market', type: 'event', status: 'ongoing', when: '2026-11-29' };
    expect(calendarBoard([today], '2026-11-29T12:00', 14).rows.map((r) => r.id)).toEqual(['t']);
    expect(calendarBoard([today], '2026-11-30T00:10', 14).rows).toEqual([]);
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
