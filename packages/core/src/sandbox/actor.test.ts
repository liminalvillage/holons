// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { attributeToolCall, scopeToolCall, type SandboxTool } from './index.js';

const tool = (name: string, fields: string[]): SandboxTool => ({
  name,
  inputSchema: { type: 'object', properties: Object.fromEntries([['holon', { type: 'string' }], ...fields.map((f) => [f, { type: 'string' }])]) },
});
const member = { id: 'me', isAdmin: false };
const admin = { id: 'boss', isAdmin: true };

describe('actor attribution', () => {
  const complete = tool('task_complete', ['taskId', 'completerId', 'isAdmin']);

  it('fills the acting member where the tool would fall back to a default', () => {
    expect(attributeToolCall(complete, { taskId: 't' }, member)).toEqual({ ok: true, input: { taskId: 't', completerId: 'me' } });
  });

  it('a member may name only themself for a completion', () => {
    expect(attributeToolCall(complete, { completerId: 'ME' }, member).ok).toBe(true);
    const res = attributeToolCall(complete, { completerId: 'someone' }, member);
    expect(res.ok).toBe(false);
  });

  it('an admin may name someone else', () => {
    expect(attributeToolCall(complete, { completerId: 'someone' }, admin)).toEqual({ ok: true, input: { completerId: 'someone' } });
  });

  it('checks JSON and object actors', () => {
    const role = tool('role_toggle_participant', ['role', 'participant']);
    expect(attributeToolCall(role, { participant: JSON.stringify({ id: 'other' }) }, member).ok).toBe(false);
    expect(attributeToolCall(role, { participant: JSON.stringify({ id: 'me' }) }, member).ok).toBe(true);
    expect(attributeToolCall(role, { participant: 'not json' }, member).ok).toBe(false);
    const appreciate = { name: 'task_add_appreciation', inputSchema: { type: 'object', properties: { holon: {}, taskId: {}, user: { type: 'object' } } } };
    expect(attributeToolCall(appreciate, { user: { id: 'other' } }, member).ok).toBe(false);
    expect(attributeToolCall(appreciate, {}, member).ok).toBe(true);
  });

  it('acting for someone else on a booking is admin-only', () => {
    const ret = tool('library_return', ['itemId', 'actor', 'onBehalf']);
    expect(attributeToolCall(ret, { onBehalf: true }, member).ok).toBe(false);
    expect(attributeToolCall(ret, { onBehalf: true }, admin).ok).toBe(true);
  });

  it('records delegation: onBehalfOf is the party', () => {
    const vote = tool('governance_vote_record', ['proposal', 'party', 'choice', 'onBehalfOf']);
    expect(attributeToolCall(vote, { proposal: 'p' }, member)).toEqual({ ok: true, input: { proposal: 'p', party: 'me', onBehalfOf: 'me' } });
    expect(attributeToolCall(vote, { party: 'other' }, member).ok).toBe(false);
    expect(attributeToolCall(vote, { party: 'other' }, admin)).toEqual({ ok: true, input: { party: 'other', onBehalfOf: 'other' } });
    expect(attributeToolCall(vote, { party: 'me', onBehalfOf: 'x' }, member).ok).toBe(false);
  });

  it('leaves records that name people as their subject alone', () => {
    const split = tool('expense_add_participant', ['expenseId', 'userId']);
    expect(attributeToolCall(split, { userId: 'other' }, member)).toEqual({ ok: true, input: { userId: 'other' } });
  });

  it('runs inside scopeToolCall when the actor key is known', () => {
    const scoped = scopeToolCall(complete, { completerId: 'someone' }, 'h1', member);
    expect(scoped.ok).toBe(false);
    const ok = scopeToolCall(complete, { taskId: 't' }, 'h1', member);
    expect(ok).toEqual({ ok: true, input: { taskId: 't', holon: 'h1', isAdmin: false, completerId: 'me' } });
    // Without a key (older callers) nothing changes.
    expect(scopeToolCall(complete, { completerId: 'someone' }, 'h1', { isAdmin: false }).ok).toBe(true);
  });
});
