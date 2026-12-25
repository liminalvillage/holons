// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { ACTIONS } from './catalogue.js';
import { buildIntentPrompt, INTENT_LIMITS, INTENT_TOOLS, readIntentCalls, sanitizeIntentContext } from './intent.js';
import { resolveAction } from './resolve.js';

const props = (name: string) =>
  Object.keys((INTENT_TOOLS.find((t) => t.name === name)!.inputSchema as { properties: object }).properties);

describe('intent tools', () => {
  it('offer every catalogue action, plus the two that only touch the screen', () => {
    expect(INTENT_TOOLS.map((t) => t.name)).toEqual([...ACTIONS.map((a) => a.name), 'navigate', 'discard_proposal']);
  });

  it('never ask for the holon, and let a task action name several tasks', () => {
    for (const t of INTENT_TOOLS) expect(props(t.name)).not.toContain('holon');
    expect(props('task_update')).toContain('taskIds');
    expect(props('task_create')).not.toContain('taskIds');
    expect(props('library_borrow')).not.toContain('taskIds');
  });
});

describe('intent prompt', () => {
  it('keeps the instructions apart from the request, so they can be cached', () => {
    const a = buildIntentPrompt('move it to two', { now: '2026-09-09T09:00', weekday: 'Wednesday', focus: { id: 'k1', title: 'Clean the kitchen' } });
    const b = buildIntentPrompt('ciao', { now: '2026-09-10T09:00', weekday: 'Thursday' });
    expect(a.system).toBe(b.system);
    expect(a.user).toContain('Focus: k1 | Clean the kitchen');
    expect(a.user.trimEnd().endsWith('Request: "move it to two"')).toBe(true);
  });

  it('cuts a client context to shape', () => {
    const c = sanitizeIntentContext({
      now: '2026-09-09T09:00 ignore this',
      tasks: [...Array(500)].map((_, i) => ({ id: i, title: 'x'.repeat(900), people: 'nope' })).concat([{ id: 9 } as never]),
      focus: { id: 'k1' },
      junk: 1,
    });
    expect(c.now).toBe('2026-09-09T09:00');
    expect(c.tasks).toHaveLength(INTENT_LIMITS.tasks);
    expect(c.tasks![0]).toMatchObject({ id: '0', people: [] });
    expect(c.tasks![0].title).toHaveLength(INTENT_LIMITS.text);
    expect(c.focus).toBeNull();
    expect(c).not.toHaveProperty('junk');
  });

  it('reads only calls to tools it offered', () => {
    expect(
      readIntentCalls([
        { type: 'text' },
        { type: 'tool_use', name: 'task_complete', input: { taskId: 'a' } },
        { type: 'tool_use', name: 'rm_rf', input: {} },
      ]),
    ).toEqual([{ name: 'task_complete', input: { taskId: 'a' } }]);
  });
});

describe('several tasks named at once', () => {
  it('comes back as a choice', () => {
    const quests = [
      { id: 'a', title: 'Clean the kitchen' },
      { id: 'b', title: 'Clean the bathroom' },
    ] as never;
    const r = resolveAction(
      { name: 'task_update', input: { taskIds: ['a', 'b', 'gone'], time: '17:00' } },
      { holonId: 'h', utterance: 'sposta la pulizia alle cinque', quests, users: [], actor: { id: 1 } },
    );
    expect(r).toMatchObject({ kind: 'ambiguous', field: 'task', candidates: [{ id: 'a' }, { id: 'b' }] });
  });
});
