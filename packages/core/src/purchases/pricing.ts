// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pooled-purchase pricing: the whole of what a shared purchase means, pure.
 *
 * Everyone's pledges add up to one order; the order's size picks the price
 * tier, and that one price applies to every pledged unit — so each pledge
 * lowers the cost for everybody else. The saving is measured against the
 * price someone would pay ordering alone: the first tier.
 */

import type { Pledge, PriceTier, Purchase } from './types.js';

const round2 = (v: number) => Math.round(v * 100) / 100;
const round4 = (v: number) => Math.round(v * 10000) / 10000;

/**
 * Clean tiers: positive prices, non-negative quantities, sorted by quantity,
 * one tier per quantity (the cheaper wins). Garbage in, `[]` out.
 */
export function normalizeTiers(raw: unknown): PriceTier[] {
  if (!Array.isArray(raw)) return [];
  const byQty = new Map<number, number>();
  for (const t of raw) {
    const minQty = Number((t as PriceTier)?.minQty);
    const unitPrice = Number((t as PriceTier)?.unitPrice);
    if (!Number.isFinite(minQty) || minQty < 0) continue;
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) continue;
    const prev = byQty.get(minQty);
    byQty.set(minQty, prev == null ? unitPrice : Math.min(prev, unitPrice));
  }
  return [...byQty.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([minQty, unitPrice]) => ({ minQty, unitPrice: round4(unitPrice) }));
}

/** The tier an order of `qty` reaches; null below the minimum order. */
export function tierFor(tiers: readonly PriceTier[], qty: number): PriceTier | null {
  let hit: PriceTier | null = null;
  for (const t of tiers) if (qty >= t.minQty) hit = t;
  return hit;
}

/** The next cheaper tier and how many more units reach it; null at the top. */
export function nextTier(tiers: readonly PriceTier[], qty: number): { tier: PriceTier; missing: number } | null {
  for (const t of tiers) if (t.minQty > qty) return { tier: t, missing: round4(t.minQty - qty) };
  return null;
}

/** Live pledges only: one per party (the latest), positive quantity. */
export function livePledges(pledges: readonly Pledge[], purchaseId?: string): Pledge[] {
  const latest = new Map<string, Pledge>();
  for (const p of pledges ?? []) {
    if (!p || (purchaseId && p.purchaseId !== purchaseId)) continue;
    const prev = latest.get(p.party);
    if (!prev || String(p.at) >= String(prev.at)) latest.set(p.party, p);
  }
  return [...latest.values()].filter((p) => Number(p.qty) > 0).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

export type PurchasePhase = 'below-minimum' | 'pooling' | 'deadline-passed' | PurchasePhaseFinal;
type PurchasePhaseFinal = 'closed' | 'ordered' | 'delivered' | 'cancelled';

export interface PurchaseSummary {
  totalQty: number;
  pledgers: number;
  /** The tier the pooled quantity reaches now (or reached at close). */
  tier: PriceTier | null;
  /** What one unit costs at that tier; null below the minimum. */
  unitPrice: number | null;
  /** The price ordering alone: the first tier. */
  basePrice: number | null;
  /** (base − unit price) × quantity, the money the pooling saves. */
  savings: number;
  /** Saving per unit, as a percentage of the base price. */
  savingsPct: number;
  next: { tier: PriceTier; missing: number } | null;
  minimumReached: boolean;
  phase: PurchasePhase;
}

/** Everything a board shows about a purchase, from the record and its pledges. */
export function summarizePurchase(purchase: Purchase, pledges: readonly Pledge[], now: number = Date.now()): PurchaseSummary {
  const tiers = normalizeTiers(purchase.tiers);
  const live = livePledges(pledges, purchase.id);
  const pooled = round4(live.reduce((s, p) => s + Number(p.qty), 0));
  const final = purchase.status !== 'open' && purchase.finalQty != null;
  const totalQty = final ? Number(purchase.finalQty) : pooled;
  const tier = tierFor(tiers, totalQty);
  const unitPrice = final && purchase.finalUnitPrice != null ? Number(purchase.finalUnitPrice) : (tier?.unitPrice ?? null);
  const basePrice = tiers[0]?.unitPrice ?? null;
  const perUnit = basePrice != null && unitPrice != null ? Math.max(0, basePrice - unitPrice) : 0;
  const minimumReached = tiers.length > 0 && totalQty >= tiers[0].minQty && totalQty > 0;
  let phase: PurchasePhase;
  if (purchase.status !== 'open') phase = purchase.status;
  else if (purchase.deadline && Date.parse(purchase.deadline) <= now) phase = 'deadline-passed';
  else phase = minimumReached ? 'pooling' : 'below-minimum';
  return {
    totalQty,
    pledgers: live.length,
    tier,
    unitPrice,
    basePrice,
    savings: round2(perUnit * totalQty),
    savingsPct: basePrice ? round2((perUnit / basePrice) * 100) : 0,
    next: purchase.status === 'open' ? nextTier(tiers, totalQty) : null,
    minimumReached,
    phase,
  };
}

export interface SettlementLine {
  party: string;
  name?: string;
  qty: number;
  cost: number;
}

/** What each pledger owes at `unitPrice`. */
export function settlementLines(pledges: readonly Pledge[], unitPrice: number, purchaseId?: string): SettlementLine[] {
  return livePledges(pledges, purchaseId).map((p) => ({
    party: p.party,
    ...(p.name ? { name: p.name } : {}),
    qty: Number(p.qty),
    cost: round2(Number(p.qty) * unitPrice),
  }));
}
