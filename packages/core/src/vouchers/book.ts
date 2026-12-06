// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The voucher book: who holds how many of each voucher, read off the
 * issuer's two Flows logs — pure.
 *
 * A holder's balance is the Flows access rule unchanged (`claimHeadroom`):
 * what directed mints opened for them, plus what was given to them, less
 * what they gave, redeemed, or still have awaiting a verdict.
 */

import {
  claimHeadroom,
  claimTotalsOf,
  withGranted,
  type FoldedClaims,
  type FoldedMints,
} from '../flows/index.js';
import { isVoucherExpired, voucherUnit, type VoucherDef } from './catalog.js';

const round = (v: number) => Math.round(v * 100) / 100;

export interface VoucherHolding {
  party: string;
  /** Issued to them directly. */
  issued: number;
  received: number;
  given: number;
  /** Redeemed: claims approved or served. */
  redeemed: number;
  /** Gives and redemptions awaiting a verdict. */
  pending: number;
  /** What they may still give or redeem. */
  balance: number;
}

export type VoucherMoveKind = 'issue' | 'give' | 'redeem';

export interface VoucherMove {
  id: string;
  kind: VoucherMoveKind;
  /** Absent on an issue (it comes from the issuer). */
  from?: string;
  /** Absent on a redeem (it goes back to the issuer). */
  to?: string;
  amount: number;
  status: string;
  memo?: string;
  /** Unix seconds. */
  at: number;
}

export interface VoucherPosition {
  def: VoucherDef;
  expired: boolean;
  /** Everything ever issued. */
  issued: number;
  redeemed: number;
  /** Issued and not yet redeemed: what the issuer still owes. */
  outstanding: number;
  holders: VoucherHolding[];
  /** Newest first. */
  moves: VoucherMove[];
}

export interface VoucherBookInput {
  defs: readonly VoucherDef[];
  mints: FoldedMints | null | undefined;
  claims: FoldedClaims | null | undefined;
  now?: number;
}

/** The access table voucher units are judged under: directed mints, nothing else. */
export function voucherRights(mints: FoldedMints | null | undefined) {
  return withGranted({}, mints?.granted);
}

export function buildVoucherBook(input: VoucherBookInput): VoucherPosition[] {
  const now = input.now ?? Date.now();
  const rights = voucherRights(input.mints);
  return input.defs.map((def) => {
    const unit = voucherUnit(def.unit);
    const parties = new Set<string>();
    for (const [party, row] of Object.entries(rights)) if ((row[unit] ?? 0) > 0) parties.add(party);
    for (const [party, row] of Object.entries(input.claims?.byParty ?? {})) if (row[unit]) parties.add(party);

    const holders: VoucherHolding[] = [...parties].map((party) => {
      const t = claimTotalsOf(input.claims, party, unit);
      return {
        party,
        issued: round(rights[party]?.[unit] ?? 0),
        received: round(t.received),
        given: round(t.given),
        redeemed: round(t.claimed + t.settled),
        pending: round(t.pending),
        balance: claimHeadroom(rights, input.claims, party, unit) ?? 0,
      };
    });
    holders.sort((a, b) => b.balance - a.balance || (a.party < b.party ? -1 : 1));

    const moves: VoucherMove[] = [];
    for (const m of input.mints?.mints ?? []) {
      if (m.unit !== unit || !m.to) continue;
      moves.push({ id: m.id, kind: 'issue', to: m.to, amount: m.amount, status: m.status, ...(m.memo ? { memo: m.memo } : {}), at: m.createdAt });
    }
    for (const t of input.claims?.transfers ?? []) {
      if (t.unit !== unit) continue;
      moves.push({ id: t.id, kind: 'give', from: t.party, to: t.to, amount: t.amount, status: t.status, ...(t.memo ? { memo: t.memo } : {}), at: t.createdAt });
    }
    for (const c of input.claims?.claims ?? []) {
      if (c.unit !== unit) continue;
      moves.push({ id: c.id, kind: 'redeem', from: c.party, amount: c.amount, status: c.status, ...(c.memo ? { memo: c.memo } : {}), at: c.createdAt });
    }
    moves.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));

    const issued = round(holders.reduce((s, h) => s + h.issued, 0));
    const redeemed = round(holders.reduce((s, h) => s + h.redeemed, 0));
    return { def, expired: isVoucherExpired(def, now), issued, redeemed, outstanding: round(issued - redeemed), holders, moves };
  });
}

/** One party's balance in every voucher of a book (zero balances dropped). */
export function holdingsOf(book: readonly VoucherPosition[], party: string): { def: VoucherDef; balance: number; expired: boolean }[] {
  const out: { def: VoucherDef; balance: number; expired: boolean }[] = [];
  for (const pos of book) {
    const h = pos.holders.find((x) => x.party === String(party));
    if (h && h.balance > 0) out.push({ def: pos.def, balance: h.balance, expired: pos.expired });
  }
  return out;
}

/** A party's balance in one voucher; zero when they hold none. */
export function balanceOf(book: readonly VoucherPosition[], issuer: string, unit: string, party: string): number {
  const pos = book.find((p) => p.def.issuer === String(issuer) && p.def.unit === voucherUnit(unit));
  return pos?.holders.find((h) => h.party === String(party))?.balance ?? 0;
}
