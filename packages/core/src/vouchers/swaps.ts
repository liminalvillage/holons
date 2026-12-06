// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The voucher swap market: "I give 10 MEAL for 8 FUEL".
 *
 * A swap is only an offer (`voucher_swaps` lens on the holon hosting the
 * market). Its state is never written: it is READ from the two issuers'
 * logs, where each side's leg is an ordinary give tagged `swap:<id>`.
 *
 *   - the taker moves first, giving what the maker wants (leg B), which
 *     names the taker; the maker then gives what was offered (leg A);
 *   - a party giving a voucher it ISSUES does so with a directed mint, so
 *     two organisations swap their own vouchers without either needing a
 *     seat in the other's logs;
 *   - the first taker leg in time wins; any later one is listed in
 *     `extraTakers`, for the maker to give back.
 */

import type { FoldedClaims, FoldedMints } from '../flows/index.js';
import { VoucherError, voucherUnit, type VoucherDef } from './catalog.js';
import { giveVoucher, issueVoucher, type VoucherAppend } from './actions.js';

export const VOUCHER_SWAPS_LENS = 'voucher_swaps';

export interface SwapSide {
  issuer: string;
  unit: string;
  amount: number;
}

export interface VoucherSwap {
  id: string;
  maker: string;
  makerName?: string;
  /** What the maker gives. */
  give: SwapSide;
  /** What the maker wants back. */
  want: SwapSide;
  note?: string;
  created: string;
  cancelled?: boolean;
}

export const swapMemo = (id: string) => `swap:${id}`;

const side = (s: Partial<SwapSide> | undefined): SwapSide => ({
  issuer: String(s?.issuer ?? '').trim(),
  unit: voucherUnit(s?.unit),
  amount: Math.round(Number(s?.amount) * 100) / 100,
});

export function buildSwap(input: { maker: string; makerName?: string; give: SwapSide; want: SwapSide; note?: string; id?: string; now?: number }): VoucherSwap {
  const now = input.now ?? Date.now();
  const give = side(input.give);
  const want = side(input.want);
  const maker = String(input.maker ?? '').trim();
  if (!maker) throw new VoucherError('invalid', 'A swap needs a maker.');
  for (const s of [give, want]) {
    if (!s.issuer || !s.unit) throw new VoucherError('invalid', 'Name both vouchers.');
    if (!(s.amount > 0)) throw new VoucherError('invalid', 'Both amounts must be positive.');
  }
  if (give.issuer === want.issuer && give.unit === want.unit) throw new VoucherError('invalid', 'A swap trades two different vouchers.');
  return {
    id: input.id ?? `swap-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    maker,
    ...(input.makerName ? { makerName: input.makerName } : {}),
    give,
    want,
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    created: new Date(now).toISOString(),
  };
}

export function normalizeSwap(raw: unknown): VoucherSwap | null {
  const r = raw as Partial<VoucherSwap> | null;
  if (!r || !r.id || !r.maker || !r.give || !r.want) return null;
  return {
    id: String(r.id),
    maker: String(r.maker),
    ...(r.makerName ? { makerName: String(r.makerName) } : {}),
    give: side(r.give),
    want: side(r.want),
    ...(r.note ? { note: String(r.note) } : {}),
    created: String(r.created ?? ''),
    ...(r.cancelled ? { cancelled: true } : {}),
  };
}

/** One issuer's logs, as folded. */
export interface IssuerLogs {
  mints?: FoldedMints | null;
  claims?: FoldedClaims | null;
}

export interface SwapLeg {
  id: string;
  from: string;
  to: string;
  amount: number;
  status: string;
  at: number;
}

export type SwapStatus = 'open' | 'taken' | 'settled' | 'cancelled';

export interface SwapState {
  status: SwapStatus;
  taker?: string;
  /** The taker's leg: what the maker wanted, given to the maker. */
  takerLeg?: SwapLeg;
  /** The maker's leg: what the maker offered, given to the taker. */
  makerLeg?: SwapLeg;
  /** Parties who also gave a taker leg after the first one. */
  extraTakers: string[];
}

/** Every leg tagged with this swap in one issuer's logs, for one unit. */
function legsIn(logs: IssuerLogs | null | undefined, issuer: string, unit: string, memo: string): SwapLeg[] {
  const out: SwapLeg[] = [];
  for (const t of logs?.claims?.transfers ?? []) {
    if (t.unit !== unit || t.memo !== memo || t.status === 'rejected') continue;
    out.push({ id: t.id, from: t.party, to: t.to, amount: t.amount, status: t.status, at: t.createdAt });
  }
  for (const m of logs?.mints?.mints ?? []) {
    if (m.unit !== unit || m.memo !== memo || !m.to || m.status === 'rejected') continue;
    out.push({ id: m.id, from: issuer, to: m.to, amount: m.amount, status: m.status, at: m.createdAt });
  }
  return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

/** Read a swap's state off the issuers' logs. `logsOf(issuer)` gives each issuer's folds. */
export function swapState(swap: VoucherSwap, logsOf: (issuer: string) => IssuerLogs | null | undefined): SwapState {
  const memo = swapMemo(swap.id);
  const takerLegs = legsIn(logsOf(swap.want.issuer), swap.want.issuer, swap.want.unit, memo).filter(
    (l) => l.to === swap.maker && l.from !== swap.maker && l.amount + 0.005 >= swap.want.amount,
  );
  const first = takerLegs[0];
  const extraTakers = [...new Set(takerLegs.slice(1).map((l) => l.from))].filter((p) => p !== first?.from);
  if (!first) return { status: swap.cancelled ? 'cancelled' : 'open', extraTakers };
  const makerLeg = legsIn(logsOf(swap.give.issuer), swap.give.issuer, swap.give.unit, memo).find(
    (l) => l.from === swap.maker && l.to === first.from && l.amount + 0.005 >= swap.give.amount,
  );
  return {
    status: makerLeg ? 'settled' : 'taken',
    taker: first.from,
    takerLeg: first,
    ...(makerLeg ? { makerLeg } : {}),
    extraTakers,
  };
}

/**
 * The entry one side appends. A party giving a voucher it issues mints it to
 * the other side; anyone else gives it from their balance.
 */
export function swapLeg(
  swap: VoucherSwap,
  input: { side: 'taker' | 'maker'; party: string; counterparty?: string; def: VoucherDef; balance?: number | null; now?: number },
): VoucherAppend {
  const leg = input.side === 'taker' ? swap.want : swap.give;
  if (input.def.issuer !== leg.issuer || voucherUnit(input.def.unit) !== leg.unit) {
    throw new VoucherError('invalid', 'That is not the voucher this side of the swap gives.');
  }
  const party = String(input.party ?? '').trim();
  const to = input.side === 'taker' ? swap.maker : String(input.counterparty ?? '').trim();
  if (!to) throw new VoucherError('invalid', 'The maker gives once a taker has.');
  if (input.side === 'taker' && party === swap.maker) throw new VoucherError('self', 'You cannot take your own swap.');
  if (input.side === 'maker' && party !== swap.maker) throw new VoucherError('invalid', 'Only the maker completes their side.');
  const memo = swapMemo(swap.id);
  if (party === leg.issuer) return issueVoucher(input.def, { to, amount: leg.amount, memo, now: input.now });
  return giveVoucher(input.def, { from: party, to, amount: leg.amount, memo, balance: input.balance, now: input.now });
}
