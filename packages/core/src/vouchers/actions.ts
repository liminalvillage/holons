// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The three voucher moves as Flows log entries — what a surface appends, and
 * to which holon's log. Every move lands in the ISSUER's logs: that is where
 * the voucher is judged.
 *
 *   issue   a directed `mint` (attesters of the issuer only)
 *   give    a `transfer` from the holder
 *   redeem  a `claim` by the holder; the issuer's attesters approve it and a
 *           `payout` marks it served
 */

import {
  FLOW_CLAIMS_LENS,
  FLOW_MINTS_LENS,
  buildClaim,
  buildMint,
  buildTransfer,
} from '../flows/index.js';
import type { Appendable } from '../protocol/index.js';
import { VoucherError, isVoucherExpired, voucherUnit, type VoucherDef } from './catalog.js';

export interface VoucherAppend {
  /** The holon whose log takes the entry: always the issuer. */
  holonId: string;
  lens: typeof FLOW_CLAIMS_LENS | typeof FLOW_MINTS_LENS;
  entry: Appendable<unknown>;
}

const positive = (amount: number) => {
  const n = Math.round(Number(amount) * 100) / 100;
  if (!(n > 0) || !Number.isFinite(n)) throw new VoucherError('invalid', 'The amount must be positive.');
  return n;
};

const live = (def: VoucherDef, now?: number) => {
  if (isVoucherExpired(def, now)) throw new VoucherError('expired', `${def.name} expired on ${def.expiresOn}.`);
};

export function issueVoucher(def: VoucherDef, input: { to: string; amount: number; memo?: string; now?: number }): VoucherAppend {
  live(def, input.now);
  const to = String(input.to ?? '').trim();
  if (!to) throw new VoucherError('invalid', 'Issue to whom?');
  return {
    holonId: def.issuer,
    lens: FLOW_MINTS_LENS,
    entry: buildMint({ amount: positive(input.amount), unit: voucherUnit(def.unit), to, memo: input.memo, at: input.now }) as Appendable<unknown>,
  };
}

export function giveVoucher(
  def: VoucherDef,
  input: { from: string; to: string; amount: number; memo?: string; balance?: number | null; now?: number },
): VoucherAppend {
  live(def, input.now);
  const from = String(input.from ?? '').trim();
  const to = String(input.to ?? '').trim();
  if (!from || !to) throw new VoucherError('invalid', 'A give names a giver and a receiver.');
  if (from === to) throw new VoucherError('self', 'A give names someone else.');
  const amount = positive(input.amount);
  if (input.balance != null && amount > input.balance + 0.005) throw new VoucherError('over', `You hold ${input.balance} ${def.unit}.`);
  return {
    holonId: def.issuer,
    lens: FLOW_CLAIMS_LENS,
    entry: buildTransfer({ party: from, to, amount, unit: voucherUnit(def.unit), memo: input.memo, at: input.now }) as Appendable<unknown>,
  };
}

export const REDEEM_MEMO = 'redeem';

export function redeemVoucher(
  def: VoucherDef,
  input: { holder: string; amount: number; memo?: string; balance?: number | null; now?: number },
): VoucherAppend {
  live(def, input.now);
  const holder = String(input.holder ?? '').trim();
  if (!holder) throw new VoucherError('invalid', 'Who redeems?');
  const amount = positive(input.amount);
  if (input.balance != null && amount > input.balance + 0.005) throw new VoucherError('over', `You hold ${input.balance} ${def.unit}.`);
  const memo = input.memo?.trim() ? `${REDEEM_MEMO}: ${input.memo.trim()}` : REDEEM_MEMO;
  return {
    holonId: def.issuer,
    lens: FLOW_CLAIMS_LENS,
    entry: buildClaim({ party: holder, amount, unit: voucherUnit(def.unit), memo, at: input.now }) as Appendable<unknown>,
  };
}

/** Append a voucher move through any store with `append` (holosphere). */
export async function appendVoucherMove(
  hs: { append(holonId: string, lens: string, item: unknown, opts?: { refs?: unknown }): Promise<unknown> },
  move: VoucherAppend,
): Promise<unknown> {
  const e = move.entry as { item: unknown; refs?: unknown };
  return hs.append(move.holonId, move.lens, e.item, { refs: e.refs });
}
