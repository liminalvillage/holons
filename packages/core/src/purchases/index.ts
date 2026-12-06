// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/purchases — shared (pooled) purchases.
 *
 * Someone opens a purchase with a supplier's price tiers; members pledge
 * quantities; the pooled total picks the tier and that one price applies to
 * every unit, so each pledge makes the purchase cheaper for everyone. On
 * close the organizer's order is fixed and each pledge becomes an expense
 * fronted by the organizer, so the expenses domain carries who owes what.
 *
 * The hex-cell group buy (`@holons/core/needs` groupbuy) is the ambient,
 * need-driven cousin; this one is deliberate: a supplier, a price list and a
 * deadline.
 */

export * from './types.js';
export {
  livePledges,
  nextTier,
  normalizeTiers,
  settlementLines,
  summarizePurchase,
  tierFor,
  type PurchasePhase,
  type PurchaseSummary,
  type SettlementLine,
} from './pricing.js';
export {
  PurchaseError,
  buildPurchase,
  closePurchase,
  createPurchase,
  normalizePledge,
  normalizePurchase,
  pledgeId,
  pledgeToPurchase,
  purchaseExpenses,
  readPurchases,
  setPurchaseStatus,
  type ClosePurchaseResult,
  type PurchaseInput,
  type PurchaseStore,
  type PurchaseWithPledges,
} from './operations.js';
