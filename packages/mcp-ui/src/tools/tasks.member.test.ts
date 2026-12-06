// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The member-facing task tools the Telegram card has buttons for: delete,
// veto, log time, recurrence, one dependency at a time, free card types.
import { describe, expect, it } from 'vitest';
import { questKind, type Quest } from '@holons/core/tasks';
import { registerTasksTools } from './tasks.js';
import type { ToolDeps } from './index.js';

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;

function setup(seed: Record<string, Quest>, actorId = 'anna') {
  const db: Record<string, Record<string, unknown>> = { 'h/quests': { ...seed } };
  const deleted: string[] = [];
  const hs = {
    appname: 'test',
    get: async (holon: string, lens: string, key: string) => db[`${holon}/${lens}`]?.[key] ?? null,
    getAll: async (holon: string, lens: string) => Object.values(db[`${holon}/${lens}`] ?? {}),
    put: async (holon: string, lens: string, rec: { id?: string | number }) => {
      (db[`${holon}/${lens}`] ??= {})[String(rec.id)] = rec;
      return true;
    },
    delete: async (holon: string, lens: string, key: string) => {
      delete db[`${holon}/${lens}`]?.[key];
      deleted.push(`${holon}/${lens}/${key}`);
      return true;
    },
  };
  const deps: ToolDeps = {
    getHoloSphere: async () => hs,
    resolveActor: () => ({ id: actorId, first_name: 'Anna' }),
  };
  const tools = new Map<string, Handler>();
  registerTasksTools({ registerTool: (n: string, _d: unknown, h: Handler) => tools.set(n, h), tool: () => {} } as never, deps);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await tools.get(name)!(args);
    return { error: r.isError === true, body: JSON.parse(r.content[0].text) };
  };
  return { db, deleted, call };
}

const quest = (id: string, over: Partial<Quest> = {}): Quest => ({
  id,
  title: `Task ${id}`,
  status: 'ongoing',
  type: 'task',
  initiator: { id: 'marco' },
  participants: [],
  appreciation: [],
  stoppers: [],
  dependencies: [],
  timeTracking: {},
  ...over,
});

describe('task_delete', () => {
  it('refuses a member who did not start the task', async () => {
    const { call, deleted } = setup({ a: quest('a') });
    const r = await call('task_delete', { holon: 'h', taskId: 'a' });
    expect(r.error).toBe(true);
    expect(deleted).toEqual([]);
  });

  it('lets the initiator, and an admin, delete', async () => {
    const mine = setup({ a: quest('a', { initiator: { id: 'anna' } }) });
    expect((await mine.call('task_delete', { holon: 'h', taskId: 'a' })).error).toBe(false);
    expect(mine.deleted).toEqual(['h/quests/a']);
    const admin = setup({ a: quest('a') });
    const r = await admin.call('task_delete', { holon: 'h', taskRef: 'task a', isAdmin: true });
    expect(r.body).toMatchObject({ success: true, deleted: { id: 'a' }, sourceDeleted: true });
  });

  it('reports a missing task', async () => {
    const { call } = setup({});
    expect((await call('task_delete', { holon: 'h', taskId: 'zz', isAdmin: true })).error).toBe(true);
  });
});

describe('task_toggle_stop', () => {
  it('vetoes then withdraws as the caller', async () => {
    const { call, db } = setup({ a: quest('a') });
    const on = await call('task_toggle_stop', { holon: 'h', taskId: 'a' });
    expect(on.body).toMatchObject({ stopped: true, status: 'stopped' });
    expect((db['h/quests'].a as Quest).stoppers).toEqual([{ id: 'anna', firstName: 'Anna', username: undefined }]);
    const off = await call('task_toggle_stop', { holon: 'h', taskId: 'a' });
    expect(off.body).toMatchObject({ stopped: false, status: 'ongoing' });
  });
});

describe('task_log_time', () => {
  it('logs hours for the caller, makes them a participant, and refuses going below zero', async () => {
    const { call, db } = setup({ a: quest('a') });
    const r = await call('task_log_time', { holon: 'h', taskId: 'a', hours: 1.5 });
    expect(r.body).toMatchObject({ success: true, loggedHours: 1.5 });
    const saved = db['h/quests'].a as Quest;
    expect(saved.timeTracking).toEqual({ anna: 1.5 });
    expect(saved.participants.map((p) => p.id)).toEqual(['anna']);
    expect((await call('task_log_time', { holon: 'h', taskId: 'a', hours: -2 })).error).toBe(true);
    await call('task_log_time', { holon: 'h', taskId: 'a', hours: -1.5 });
    expect((db['h/quests'].a as Quest).participants).toEqual([]);
  });

  it('refuses a completed task', async () => {
    const { call } = setup({ a: quest('a', { status: 'completed' }) });
    expect((await call('task_log_time', { holon: 'h', taskId: 'a', hours: 1 })).error).toBe(true);
  });
});

describe('task_update extras', () => {
  it('sets and stops recurrence without any catalogue field', async () => {
    const { call, db } = setup({ a: quest('a', { when: '2026-09-10' }) });
    const r = await call('task_update', { holon: 'h', taskId: 'a', frequency: 'weekly' });
    expect(r.error).toBe(false);
    expect(r.body.warning).toBeUndefined();
    expect((db['h/quests'].a as Quest).frequency).toBe('weekly');
    await call('task_update', { holon: 'h', taskId: 'a', frequency: 'none' });
    expect((db['h/quests'].a as Quest).frequency).toBeNull();
  });

  it('warns when a recurring task has no start', async () => {
    const { call } = setup({ a: quest('a') });
    const r = await call('task_update', { holon: 'h', taskId: 'a', frequency: 'daily' });
    expect(r.body.warning).toMatch(/no scheduled start/);
  });

  it('adds and removes one dependency, refusing cycles and unknown tasks', async () => {
    const { call, db } = setup({ a: quest('a'), b: quest('b', { dependencies: ['a'] }) });
    const add = await call('task_update', { holon: 'h', taskId: 'b', addDependency: 'zz-unknown-id' });
    expect(add.error).toBe(true);
    const cyc = await call('task_update', { holon: 'h', taskId: 'a', addDependency: 'b' });
    expect(cyc.error).toBe(true);
    expect(cyc.body.error).toMatch(/cycle/);
    await call('task_update', { holon: 'h', taskId: 'b', removeDependency: 'a' });
    expect((db['h/quests'].b as Quest).dependencies).toEqual([]);
    await call('task_update', { holon: 'h', taskId: 'a', addDependency: 'b' });
    expect((db['h/quests'].a as Quest).dependencies).toEqual(['b']);
  });

  it('refuses a call with nothing to change', async () => {
    const { call } = setup({ a: quest('a') });
    expect((await call('task_update', { holon: 'h', taskId: 'a' })).error).toBe(true);
  });
});

describe('task_create types and frequency', () => {
  it('creates a note that is not a task, and a recurring task', async () => {
    const { call } = setup({});
    const note = await call('task_create', { holon: 'h', title: 'Compost the paper', type: 'idea' });
    expect(note.body.task.type).toBe('idea');
    expect(questKind(note.body.task)).toBe('other');
    const rec = await call('task_create', { holon: 'h', title: 'Water plants', date: '2026-09-10', frequency: 'daily' });
    expect(rec.body.task.frequency).toBe('daily');
    expect(rec.body.warning).toBeUndefined();
  });
});

describe('task_complete on a recurring task', () => {
  const weekly = () => quest('w', { when: '2026-01-05', frequency: 'weekly', participants: [{ id: 'anna', first_name: 'Anna' }] } as Partial<Quest>);

  it('ticks off one occurrence and keeps the series open', async () => {
    const { db, call } = setup({ w: weekly() });
    const r = await call('task_complete', { holon: 'h', taskId: 'w', occurrence: '2026-01-12' });
    expect(r.error).toBe(false);
    expect(r.body).toMatchObject({ success: true, recurring: true, occurrence: '2026-01-12' });
    const saved = db['h/quests'].w as Quest & { completedOccurrences?: string[] };
    expect(saved.status).toBe('ongoing');
    expect(saved.completedOccurrences).toEqual(['2026-01-12']);
  });

  it('without an occurrence, ticks the next one still open', async () => {
    const { db, call } = setup({ w: weekly() });
    const first = await call('task_complete', { holon: 'h', taskId: 'w' });
    expect(first.body.recurring).toBe(true);
    const second = await call('task_complete', { holon: 'h', taskId: 'w' });
    expect(second.body.occurrence).not.toBe(first.body.occurrence);
    expect((db['h/quests'].w as { completedOccurrences: string[] }).completedOccurrences).toHaveLength(2);
    expect((db['h/quests'].w as Quest).status).toBe('ongoing');
  });

  it('refuses the same occurrence twice, and a stranger', async () => {
    const { call } = setup({ w: weekly() });
    await call('task_complete', { holon: 'h', taskId: 'w', occurrence: '2026-01-12' });
    expect((await call('task_complete', { holon: 'h', taskId: 'w', occurrence: '2026-01-12' })).error).toBe(true);
    const other = setup({ w: weekly() }, 'zoe');
    expect((await other.call('task_complete', { holon: 'h', taskId: 'w', occurrence: '2026-01-12' })).error).toBe(true);
  });
});
