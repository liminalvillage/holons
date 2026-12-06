import { describe, expect, it } from 'vitest';
import {
  addParticipant,
  changeSplit,
  createExpense,
  removeParticipant,
  splitAmongAll,
  toggleParticipant,
} from './operations.js';
import type { Expense } from './types.js';

const expense: Expense = {
  id: 1,
  date: 0,
  amount: 12,
  currency: 'eur',
  description: 'beers',
  paidBy: 1,
  splitWith: [1, 2],
};

describe('createExpense', () => {
  it('rejects non-positive or non-numeric amounts', () => {
    expect(createExpense({ id: 1, amount: 0, currency: 'eur', description: 'x', paidBy: 1 })).toBeNull();
    expect(createExpense({ id: 1, amount: NaN, currency: 'eur', description: 'x', paidBy: 1 })).toBeNull();
  });

  it('normalizes currency and strips leading prepositions', () => {
    const e = createExpense({
      id: 1,
      amount: 5,
      currency: 'EUR',
      description: 'for pizza',
      paidBy: 1,
    });
    expect(e).not.toBeNull();
    expect(e!.currency).toBe('eur');
    expect(e!.description).toBe('pizza');
  });

  it('keeps the split empty when splitWith is omitted', () => {
    const e = createExpense({
      id: 1,
      amount: 5,
      currency: 'eur',
      description: 'solo',
      paidBy: 1,
    });
    expect(e!.splitWith).toEqual([]);
  });
});

describe('toggleParticipant', () => {
  it('adds when absent', () => {
    const seeded: Expense = { ...expense, splitWith: [] };
    const next = toggleParticipant(seeded, 2);
    expect(next.splitWith).toEqual([2]);
  });

  it('removes when present and leaves the split empty', () => {
    const seeded: Expense = { ...expense, splitWith: [2] };
    const next = toggleParticipant(seeded, 2);
    expect(next.splitWith).toEqual([]);
  });

  it('does not mutate the input', () => {
    const original = { ...expense, splitWith: [...expense.splitWith] };
    toggleParticipant(expense, 3);
    expect(expense).toEqual(original);
  });
});

describe('addParticipant / removeParticipant / splitAmongAll', () => {
  it('addParticipant is idempotent', () => {
    expect(addParticipant(expense, 2).splitWith).toEqual([1, 2]);
    expect(addParticipant(expense, 3).splitWith).toEqual([1, 2, 3]);
  });

  it('removeParticipant filters by string-equality', () => {
    expect(removeParticipant(expense, '2').splitWith).toEqual([1]);
  });

  it('splitAmongAll replaces the split', () => {
    expect(splitAmongAll(expense, [10, 20]).splitWith).toEqual([10, 20]);
  });
});

describe('changeSplit', () => {
  const saved = { ...expense, created: '2026-01-01T00:00:00.000Z', picture: 'p' } as Expense;

  it('applies add / remove / toggle / all and keeps every other field', () => {
    expect(changeSplit(saved, { op: 'add', userId: 3 }).splitWith).toEqual([1, 2, 3]);
    expect(changeSplit(saved, { op: 'add', userId: '2' }).splitWith).toEqual([1, 2]);
    expect(changeSplit(saved, { op: 'remove', userId: '1' }).splitWith).toEqual([2]);
    expect(changeSplit(saved, { op: 'toggle', userId: 2 }).splitWith).toEqual([1]);
    const all = changeSplit(saved, { op: 'all', members: [1, 2, 3, 4] });
    expect(all.splitWith).toEqual([1, 2, 3, 4]);
    const { splitWith: _s, ...rest } = all;
    const { splitWith: _o, ...orig } = saved;
    expect(rest).toEqual(orig);
  });

  it('refuses an unknown op', () => {
    expect(() => changeSplit(saved, { op: 'nope' } as never)).toThrow(/unknown split op/);
  });
});
