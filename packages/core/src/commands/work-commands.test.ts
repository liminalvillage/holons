// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Work-management commands + parity: the command registry is the shared
// catalogue every UI (MCP command_execute, ai-ui, text-ui) reads.

import { describe, expect, it } from 'vitest';
import { commandRegistry, executeCommand } from './index.js';
import type { TaskEvent } from '../tasks/events.js';

function fakeStore(seed: Record<string, Record<string, any>> = {}) {
  const lenses: Record<string, Record<string, any>> = { ...seed };
  const key = (h: string, l: string) => `${h}/${l}`;
  return {
    async put(h: string, l: string, v: any) {
      (lenses[key(h, l)] ??= {})[v.id] = v;
    },
    async get(h: string, l: string, id?: string) {
      return lenses[key(h, l)]?.[String(id)] ?? null;
    },
    async getAll(h: string, l: string) {
      return Object.values(lenses[key(h, l)] ?? {});
    },
  };
}

describe('work commands in the shared catalogue', () => {
  it('registers the task-work commands', () => {
    for (const name of ['updateTask', 'assignTask', 'listMyTasks', 'search']) {
      expect(commandRegistry.has(name)).toBe(true);
    }
  });

  it('createTask carries work fields and emits assigned events', async () => {
    const store = fakeStore();
    const events: TaskEvent[] = [];
    const res = await executeCommand(
      'createTask',
      { holonId: 'h', title: 'Ship', assignees: ['bob'], priority: 'high', dueDate: '2030-01-01' },
      { userId: 'alice', holosphere: store, extra: { taskEventSink: (e: TaskEvent) => events.push(e) } },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      const t = (res.data as any).task;
      expect(t).toMatchObject({ assignees: ['bob'], priority: 'high', dueDate: '2030-01-01' });
    }
    expect(events).toMatchObject([{ type: 'task.assigned', userId: 'bob', by: 'alice' }]);
  });

  it('createTask without work fields leaves the record unchanged in shape', async () => {
    const res = await executeCommand('createTask', { holonId: 'h', title: 'Plain' }, {});
    expect(res.ok).toBe(true);
    if (res.ok) {
      const t = (res.data as any).task;
      expect(t.assignees).toBeUndefined();
      expect(t.priority).toBeUndefined();
    }
  });

  it('assign / updateTask / listMyTasks / search round trip', async () => {
    const store = fakeStore();
    await store.put('h', 'quests', { id: 't1', title: 'Roof repair', status: 'ongoing', participants: [] });
    await store.put('h', 'quests', { id: 't2', title: 'Other', status: 'ongoing', participants: [] });
    const ctx = { userId: 'alice', holosphere: store };

    const a = await executeCommand('assignTask', { holonId: 'h', taskId: 't1', userId: 'bob' }, ctx);
    expect(a.ok && (a.data as any).task.assignees).toEqual(['bob']);

    const u = await executeCommand(
      'updateTask',
      { holonId: 'h', taskId: 't1', priority: 'urgent', dueDate: '2030-05-05', workflowStatus: 'in_progress' },
      ctx,
    );
    expect(u.ok).toBe(true);

    const bad = await executeCommand('updateTask', { holonId: 'h', taskId: 't1', priority: 'nope' }, ctx);
    expect(bad.ok).toBe(false);

    const mine = await executeCommand('listMyTasks', { holonId: 'h', userId: 'bob' }, ctx);
    expect(mine.ok && (mine.data as any).tasks.map((t: any) => t.id)).toEqual(['t1']);

    const s = await executeCommand('search', { holonId: 'h', query: 'roof' }, ctx);
    expect(s.ok && (s.data as any).hits.map((h: any) => h.id)).toEqual(['t1']);

    const un = await executeCommand(
      'assignTask',
      { holonId: 'h', taskId: 't1', userId: 'bob', unassign: true },
      ctx,
    );
    expect(un.ok && (un.data as any).task.assignees).toEqual([]);
  });

  it('honours a holon custom status list', async () => {
    const store = fakeStore();
    await store.put('h', 'settings', { id: 'h', taskStatuses: [{ key: 'review', label: 'Review' }] });
    await store.put('h', 'quests', { id: 't1', title: 'X', status: 'ongoing', participants: [] });
    const ok = await executeCommand(
      'updateTask',
      { holonId: 'h', taskId: 't1', workflowStatus: 'review' },
      { holosphere: store },
    );
    expect(ok.ok).toBe(true);
    const bad = await executeCommand(
      'updateTask',
      { holonId: 'h', taskId: 't1', workflowStatus: 'todo' },
      { holosphere: store },
    );
    expect(bad.ok).toBe(false);
  });
});
