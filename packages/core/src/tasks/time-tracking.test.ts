// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { logTime } from './time-tracking.js';
import { planTaskCompletion } from './completion-plan.js';
import { DEFAULT_EQUATION } from '../scoring/index.js';
import type { Quest } from './types.js';

const anna = { id: 'anna', first_name: 'Anna' };
const quest = (over: Partial<Quest> = {}): Quest => ({
  id: 'q1',
  title: 'Fix the fence',
  status: 'ongoing',
  initiator: { id: 'marco' },
  participants: [],
  appreciation: [],
  timeTracking: {},
  ...over,
});

describe('logTime', () => {
  it('adds hours and makes the member a participant (once)', () => {
    const r = logTime(quest(), anna, 1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.task.timeTracking).toEqual({ anna: 1 });
    expect(r.task.participants).toEqual([anna]);
    const again = logTime(r.task, anna, 0.25);
    expect(again.ok && again.task.timeTracking).toEqual({ anna: 1.25 });
    expect(again.ok && again.task.participants).toHaveLength(1);
  });

  it('matches numeric and string ids alike and tolerates a missing timeTracking', () => {
    const q = quest({ participants: [{ id: 7 }], timeTracking: undefined });
    const r = logTime(q, { id: '7' }, 0.5);
    expect(r.ok && r.task.participants).toEqual([{ id: 7 }]);
    expect(r.ok && r.task.timeTracking).toEqual({ '7': 0.5 });
  });

  it('subtracts, refusing to go below zero', () => {
    const q = quest({ timeTracking: { anna: 0.5 }, participants: [anna] });
    const r = logTime(q, anna, -1);
    expect(r).toEqual({ ok: false, reason: 'insufficient', logged: 0.5 });
    const ok = logTime(q, anna, -0.25);
    expect(ok.ok && ok.task.timeTracking).toEqual({ anna: 0.25 });
    expect(ok.ok && ok.task.participants).toEqual([anna]);
  });

  it('reaching zero drops a plain participant, but not the initiator or an appreciator', () => {
    const plain = logTime(quest({ timeTracking: { anna: 1 }, participants: [anna] }), anna, -1);
    expect(plain.ok && plain.task.participants).toEqual([]);
    expect(plain.ok && plain.task.timeTracking).toEqual({ anna: 0 });

    const init = logTime(quest({ initiator: { id: 'anna' }, timeTracking: { anna: 1 }, participants: [anna] }), anna, -1);
    expect(init.ok && init.task.participants).toEqual([anna]);

    const fan = logTime(quest({ appreciation: [{ id: 'anna' }], timeTracking: { anna: 1 }, participants: [anna] }), anna, -1);
    expect(fan.ok && fan.task.participants).toEqual([anna]);
  });

  it('keeps float dust out of the total', () => {
    let q = quest();
    for (let i = 0; i < 3; i++) {
      const r = logTime(q, anna, 0.1);
      if (r.ok) q = r.task;
    }
    const r = logTime(q, anna, -0.3);
    expect(r.ok && r.task.timeTracking).toEqual({ anna: 0 });
  });

  it('refuses a completed quest, zero, and a non-number', () => {
    expect(logTime(quest({ status: 'completed' }), anna, 1)).toMatchObject({ ok: false, reason: 'completed' });
    expect(logTime(quest(), anna, 0)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(logTime(quest(), anna, Number.NaN)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(logTime(quest(), { id: undefined }, 1)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('produces the shape completion turns into an hour expense', () => {
    const r = logTime(quest(), anna, 2);
    if (!r.ok) throw new Error('expected ok');
    const plan = planTaskCompletion({ ...r.task, status: 'completed' }, DEFAULT_EQUATION, { holonId: 'h', now: 1 });
    expect(plan.expenses).toEqual([
      expect.objectContaining({ id: 'q1_time_anna', amount: 2, currency: 'hour', paidBy: 'anna', splitWith: ['h'] }),
    ]);
  });
});
