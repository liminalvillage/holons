// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/premium — AI premium, one rule for every chat surface.
 *
 * A holon with premium gets the Holons assistant in plain words (mention the
 * bot, or reply to it) on Telegram, WhatsApp and Signal; commands stay free.
 * Premium is bought per holon, by the month: Telegram Stars inside Telegram,
 * Stripe on the web. Operators comp holons by hand, and holons that had the
 * assistant before premium are grandfathered. `AI_PREMIUM=required` turns
 * the gate on; off (the default), every holon is let in as before.
 *
 * Grants are an append-only log signed by the deployment's billing key, so
 * only a server holding the custody can grant (see grants.ts).
 */

export {
  DAY_MS,
  PREMIUM_LENS,
  PREMIUM_PERIOD_DAYS,
  PREMIUM_REGISTRY,
  PREMIUM_SOURCES,
  aiAllowed,
  foldPremium,
  grantCovers,
  grantEnd,
  nextPeriod,
  parsePremiumRecord,
  premiumMode,
  premiumStatus,
  type PremiumEntry,
  type PremiumGrant,
  type PremiumMode,
  type PremiumRecord,
  type PremiumRevoke,
  type PremiumSource,
  type PremiumStatus,
} from './grants.js';
export {
  createPremiumChecker,
  daysLeft,
  grantPremiumDays,
  readPremium,
  readPremiumGrants,
  revokePremium,
  writePremiumGrant,
  type GrantDaysInput,
  type PremiumChecker,
  type WritePremiumOptions,
} from './store.js';
export {
  PREMIUM_PERIOD_MS,
  STARS_CURRENCY,
  STARS_SUBSCRIPTION_PERIOD,
  parseStarsPayload,
  starsGrant,
  starsPayload,
  stripeCheckoutForm,
  stripeGrant,
  verifyStripeSignature,
  type StarsPayment,
} from './providers.js';
export { billingAuthorities, billingSigner } from './keys.js';
