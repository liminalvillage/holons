// Public surface for `@holons/core/expenses`.
//
// Authoritative source: packages/telegram-ui/src/Expenses.js (storage shape +
// balance accounting). Designed to be UI-agnostic so the web, telegram, text
// and AI UIs can share computation.
export * from './types.js';
export {
  calculateBalance,
  calculateCreditMatrix,
  coerceSplitWith,
  computeBalances,
  computeCreditMatrix,
  computeUserCurrencyBalance,
  expenseSharers,
  normalizeCurrency,
} from './balance.js';
export {
  addParticipant,
  changeSplit,
  createExpense,
  removeParticipant,
  splitAmongAll,
  toggleParticipant,
} from './operations.js';
export type { CreateExpenseInput, SplitChange } from './operations.js';
export {
  computeMutualCredit,
  createSettlement,
  creditPairs,
  debtCost,
  expenseCurrencies,
  expenseCurrency,
  isSettlement,
  participantIds,
  settlementPlan,
  summarizeMutualCredit,
} from './credit.js';
export type {
  CreateSettlementInput,
  CreditPair,
  CreditSummary,
  MutualCredit,
  SettlementCost,
} from './credit.js';
