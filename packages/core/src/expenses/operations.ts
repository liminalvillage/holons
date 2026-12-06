// Pure expense operations: validation, normalization and split mutations.
//
// Each function returns a *new* Expense (never mutates input) so callers can
// persist the result through whatever storage layer they own. The bot's
// Telegraf class keeps its UI flow but routes data shaping through here.
import { coerceSplitWith, normalizeCurrency } from './balance.js';
import type { AgentId, Expense } from './types.js';

/** Input used to construct a fresh expense before persistence. */
export interface CreateExpenseInput {
  id: AgentId;
  amount: number;
  currency: string;
  description: string;
  paidBy: AgentId;
  splitWith?: AgentId[];
  picture?: string | null;
  /** Override creation timestamp (ms since epoch; defaults to `Date.now()`). Mostly for tests. */
  now?: number;
}

/** Strip leading prepositions in the languages the bot supports. */
function stripDescriptionPreposition(description: string): string {
  return description
    .replace(/^for /i, '')
    .replace(/^per /i, '')
    .replace(/^voor /i, '')
    .replace(/^für /i, '')
    .replace(/^por /i, '')
    .replace(/^pour /i, '');
}

/**
 * Validate inputs and produce a normalized expense. Returns `null` when the
 * amount is non-positive — same contract as the bot's `addExpense` so callers
 * can keep their existing reply-on-failure code paths.
 *
 * Currency is normalized here too, so callers don't have to remember to do it.
 * `splitWith` is stored as given (empty when omitted). An empty split means
 * the whole group shares the cost — see `expenseSharers`.
 */
export function createExpense(input: CreateExpenseInput): Expense | null {
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const currency = normalizeCurrency(input.currency);
  const description = stripDescriptionPreposition(String(input.description ?? ''));
  const splitWith = input.splitWith ? [...input.splitWith] : [];

  return {
    id: input.id,
    // Canonical creation timestamp — see Expense.created.
    created: new Date(input.now ?? Date.now()).toISOString(),
    amount,
    currency,
    description,
    paidBy: input.paidBy,
    splitWith,
    picture: input.picture ?? null,
  };
}

const sameId = (a: AgentId, b: AgentId): boolean => String(a) === String(b);

/**
 * Toggle a single user in/out of the split. Removing the last participant
 * leaves the split empty — which reads as the whole group sharing it.
 */
export function toggleParticipant(expense: Expense, userId: AgentId): Expense {
  const current = coerceSplitWith(expense.splitWith);
  const isPresent = current.some((id) => sameId(id, userId));
  const next = isPresent ? current.filter((id) => !sameId(id, userId)) : [...current, userId];
  return { ...expense, splitWith: next };
}

/** Ensure `userId` is part of the split (no-op if already there). */
export function addParticipant(expense: Expense, userId: AgentId): Expense {
  const current = coerceSplitWith(expense.splitWith);
  if (current.some((id) => sameId(id, userId))) return { ...expense, splitWith: current };
  return { ...expense, splitWith: [...current, userId] };
}

/** Remove `userId` from the split, if present. */
export function removeParticipant(expense: Expense, userId: AgentId): Expense {
  const next = coerceSplitWith(expense.splitWith).filter((id) => !sameId(id, userId));
  return { ...expense, splitWith: next };
}

/** Replace the split with every known user — the "everyone" shortcut, spelled out. */
export function splitAmongAll(expense: Expense, userIds: AgentId[]): Expense {
  return { ...expense, splitWith: [...userIds] };
}

/** One edit to who shares a saved expense (the Telegram Split / Split All / toggle buttons, `/add`, `/remove`). */
export type SplitChange =
  | { op: 'add' | 'remove' | 'toggle'; userId: AgentId }
  | { op: 'all'; members: AgentId[] };

/**
 * Apply one {@link SplitChange}. Only `splitWith` changes; every other field
 * (`created`, amount, payer…) is kept. `all` spells out the given members,
 * as the bot's "Split All" does with the holon's users.
 */
export function changeSplit(expense: Expense, change: SplitChange): Expense {
  switch (change.op) {
    case 'add':
      return addParticipant(expense, change.userId);
    case 'remove':
      return removeParticipant(expense, change.userId);
    case 'toggle':
      return toggleParticipant(expense, change.userId);
    case 'all':
      return splitAmongAll(expense, change.members);
    default:
      throw new Error(`unknown split op "${(change as { op?: unknown }).op}"`);
  }
}
