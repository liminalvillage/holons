// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import type { Quest } from './types.js';
import {
  applyTaskWorkPatch,
  assignTask,
  dueAt,
  filterTasks,
  isDueSoon,
  isOverdue,
  myTasks,
  resolveTaskStatuses,
  sortTasks,
  taskAssignees,
  unassignTask,
} from './work.js';
import { assignmentEvents, dueSoonEvents, emitTaskEvents, type TaskEvent } from './events.js';

const q = (over: Partial<Quest> = {}): Quest =>
  ({ id: 'x', title: 'T', status: 'ongoing', participants: [], ...over }) as Quest;

// Local noon on 2026-03-10
const NOON = new Date(2026, 2, 10, 12, 0, 0).getTime();

describe('assignees', () => {
  it('assigns once, normalises ids, unassigns', () => {
    let t = assignTask(q(), 7);
    t = assignTask(t, '7');
    t = assignTask(t, 'bob');
    expect(taskAssignees(t)).toEqual(['7', 'bob']);
    expect(taskAssignees(unassignTask(t, 7))).toEqual(['bob']);
    expect(taskAssignees(q())).toEqual([]);
  });
});

describe('due dates', () => {
  it('bare date is due at end of that local day', () => {
    const t = q({ dueDate: '2026-03-10' });
    expect(isOverdue(t, NOON)).toBe(false);
    expect(isOverdue(t, new Date(2026, 2, 11, 0, 0, 1))).toBe(true);
    expect(dueAt(t)!.getHours()).toBe(23);
  });
  it('timed instant is due at that moment', () => {
    const t = q({ dueDate: new Date(2026, 2, 10, 11, 0).toISOString() });
    expect(isOverdue(t, NOON)).toBe(true);
  });
  it('dueSoon window excludes overdue, undated and closed', () => {
    expect(isDueSoon(q({ dueDate: '2026-03-10' }), NOON)).toBe(true);
    expect(isDueSoon(q({ dueDate: '2026-03-20' }), NOON)).toBe(false);
    expect(isDueSoon(q({ dueDate: '2026-03-09' }), NOON)).toBe(false);
    expect(isDueSoon(q(), NOON)).toBe(false);
    expect(isOverdue(q({ dueDate: '2026-03-01', status: 'completed' }), NOON)).toBe(false);
    expect(isOverdue(q({ dueDate: '2026-03-01', workflowStatus: 'done' }), NOON)).toBe(false);
  });
});

describe('statuses', () => {
  it('defaults and custom lists', () => {
    expect(resolveTaskStatuses().map((s) => s.key)).toEqual([
      'todo',
      'in_progress',
      'blocked',
      'done',
    ]);
    const custom = resolveTaskStatuses({
      taskStatuses: [{ key: 'new', label: 'New' }, { key: 'shipped', closed: true }, { key: 'new' }, {}],
    });
    expect(custom).toEqual([
      { key: 'new', label: 'New' },
      { key: 'shipped', label: 'shipped', closed: true },
    ]);
    expect(resolveTaskStatuses({ taskStatuses: [] })).toHaveLength(4);
  });
  it('custom closed status closes the task', () => {
    const st = resolveTaskStatuses({ taskStatuses: [{ key: 'new' }, { key: 'shipped', closed: true }] });
    expect(isOverdue(q({ dueDate: '2026-03-01', workflowStatus: 'shipped' }), NOON, st)).toBe(false);
  });
});

describe('filter / sort / myTasks', () => {
  const tasks = [
    q({ id: '1', title: 'b', priority: 'low', dueDate: '2026-03-12', assignees: ['me'] }),
    q({ id: '2', title: 'a', priority: 'urgent', assignees: ['me', 'you'] }),
    q({ id: '3', title: 'c', priority: 'high', dueDate: '2026-03-09', assignees: ['you'], projectId: 'p' }),
    q({ id: '4', title: 'd', dueDate: '2026-03-05', assignees: ['me'], status: 'completed' }),
  ];
  it('sorts by due with undated last, and by priority', () => {
    expect(sortTasks(tasks, 'due').map((t) => t.id)).toEqual(['4', '3', '1', '2']);
    expect(sortTasks(tasks, 'priority').map((t) => t.id)).toEqual(['2', '3', '1', '4']);
  });
  it('filters', () => {
    expect(filterTasks(tasks, { assignee: 'you' }).map((t) => t.id)).toEqual(['2', '3']);
    expect(filterTasks(tasks, { overdue: true, now: NOON }).map((t) => t.id)).toEqual(['3']);
    expect(filterTasks(tasks, { projectId: 'p' })).toHaveLength(1);
    expect(filterTasks(tasks, { priority: ['low', 'high'] })).toHaveLength(2);
    expect(filterTasks(tasks, { text: 'A' }).map((t) => t.id)).toEqual(['2']);
  });
  it('myTasks: open, assigned, soonest first', () => {
    expect(myTasks(tasks, 'me').map((t) => t.id)).toEqual(['1', '2']);
    const withPart = [...tasks, q({ id: '5', participants: [{ id: 'me' }] })];
    expect(myTasks(withPart, 'me', { includeParticipating: true }).map((t) => t.id)).toContain('5');
    expect(myTasks(withPart, 'me').map((t) => t.id)).not.toContain('5');
  });
});

describe('applyTaskWorkPatch', () => {
  it('applies valid fields and clears due date', () => {
    const t = applyTaskWorkPatch(q({ dueDate: '2026-01-01' }), {
      assignees: [1, 1, 2],
      priority: 'HIGH',
      dueDate: '',
      projectId: ' p ',
      workflowStatus: 'blocked',
    });
    expect(t).toMatchObject({ assignees: ['1', '2'], priority: 'high', dueDate: '', projectId: 'p', workflowStatus: 'blocked' });
  });
  it('rejects bad input', () => {
    expect(() => applyTaskWorkPatch(q(), { priority: 'huge' })).toThrow(/priority/);
    expect(() => applyTaskWorkPatch(q(), { dueDate: 'soon' })).toThrow(/dueDate/);
    expect(() => applyTaskWorkPatch(q(), { workflowStatus: 'nope' })).toThrow(/status/);
  });
});

describe('events', () => {
  it('emits assigned only for new, non-self assignees', () => {
    const before = q({ assignees: ['a'] });
    const after = q({ assignees: ['a', 'b', 'me'] });
    const ev = assignmentEvents('h', before, after, { by: 'me', now: 1 });
    expect(ev).toEqual([
      { type: 'task.assigned', holonId: 'h', taskId: 'x', title: 'T', userId: 'b', by: 'me', at: 1 },
    ]);
    expect(assignmentEvents('h', null, after, { now: 1 })).toHaveLength(3);
  });
  it('emits dueSoon to assignees, falling back to participants', () => {
    const ev = dueSoonEvents(
      'h',
      [
        q({ id: '1', dueDate: '2026-03-10', assignees: ['a'] }),
        q({ id: '2', dueDate: '2026-03-10', participants: [{ id: 9 }] }),
        q({ id: '3', dueDate: '2026-03-10' }),
        q({ id: '4', dueDate: '2026-04-10', assignees: ['a'] }),
      ],
      { now: NOON },
    );
    expect(ev.map((e) => e.type === 'task.dueSoon' && e.userIds)).toEqual([['a'], ['9']]);
  });
  it('a throwing sink never breaks the rest', async () => {
    const seen: TaskEvent[] = [];
    let n = 0;
    await emitTaskEvents(
      (e) => {
        if (n++ === 0) throw new Error('boom');
        seen.push(e);
      },
      assignmentEvents('h', null, q({ assignees: ['a', 'b'] }), { now: 1 }),
    );
    expect(seen).toHaveLength(1);
  });
});
