// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { DEFAULT_EQUATION } from '../scoring/equation.js';
import type { ScoreEquation } from '../scoring/index.js';
import { joinReviewCard } from '../holons/reviews.js';
import { planTaskCompletion } from './completion-plan.js';
import type { Quest } from './types.js';

// Non-zero, so a credit that should not be there would show.
const equation: ScoreEquation = { ...DEFAULT_EQUATION, initiated: 3, completed: 5 };

describe('planTaskCompletion', () => {
  it('credits the initiator and whoever completed an ordinary task', () => {
    const task: Quest = {
      id: 'q1',
      title: 'Fix the pump',
      status: 'completed',
      initiator: { id: 7 },
      participants: [{ id: 9 }],
    } as Quest;
    const plan = planTaskCompletion(task, equation);
    expect(plan.actions.map((a) => [a.type, a.user.id])).toEqual([
      ['questInitiated', 7],
      ['questCompleted', 9],
    ]);
    expect(plan.actions.every((a) => a.amount > 0)).toBe(true);
  });

  it('a join-review card is a reminder: no credits, no hours', () => {
    const card = {
      ...joinReviewCard('holon_aaaaaaaaaaaaaaaa', '4242', { pubkey: 'ab'.repeat(32), eventId: 'e'.repeat(64) }, { name: 'Kamala' }),
      timeTracking: { '4242': 1 },
      appreciation: [{ id: 1 }],
    };
    const plan = planTaskCompletion(card, equation, { holonId: '4242' });
    expect(plan.task).toBe(card);
    expect(plan.actions).toEqual([]);
    expect(plan.expenses).toEqual([]);
  });
});
