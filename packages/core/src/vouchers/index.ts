// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/vouchers — vouchers an organisation issues, and their exchange.
 *
 * A voucher is a Flows unit with a declaration (`catalog.ts`). Issuing is a
 * directed mint, giving is a transfer, redeeming is a claim, all in the
 * issuer's signed logs (`actions.ts`); balances are the Flows access rule
 * (`book.ts`). The swap market (`swaps.ts`) pairs two gives under one tag
 * and reads its state off the logs. Only parties the issuer's logs accept —
 * its members, and partner holons its policy pins — can move a voucher.
 */

export * from './catalog.js';
export * from './book.js';
export * from './actions.js';
export * from './swaps.js';
export * from './load.js';
