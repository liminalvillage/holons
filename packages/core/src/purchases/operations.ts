// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Pooled purchases against the store: open one, pledge to it, close it.
 *
 * Closing fixes the tier the pooled quantity reached and turns every pledge
 * into an expense the organizer fronted, split with that one pledger — so
 * the expenses domain (mutual credit, balances, the REA ledger it feeds)
 * carries who owes what. The organizer's own pledge is their own cost and
 * writes nothing. Re-closing is idempotent: expense ids are stable.
 */

import { createExpense, normalizeCurrency, type Expense } from '../expenses/index.js';
import { normalizeTiers, settlementLines, summarizePurchase, type SettlementLine } from './pricing.js';
import { PLEDGES_LENS, PURCHASES_LENS, PURCHASE_STATUSES, type Pledge, type Purchase, type PurchaseParty, type PurchaseStatus } from './types.js';

/** Minimal store surface (holosphere, or an identity-attributed wrapper). */
export interface PurchaseStore {
  put(holonId: string, lens: string, value: unknown): Promise<unknown>;
  get(holonId: string, lens: string, key?: string | number): Promise<unknown>;
  getAll(holonId: string, lens: string): Promise<unknown[]>;
}

export class PurchaseError extends Error {
  constructor(
    public code: 'invalid' | 'not-found' | 'not-open' | 'not-organizer' | 'below-minimum',
    message: string,
  ) {
    super(message);
    this.name = 'PurchaseError';
  }
}

export interface PurchaseInput {
  title?: string;
  item: string;
  supplier?: string;
  unit?: string;
  currency: string;
  tiers: unknown;
  deadline?: string | null;
  organizer: PurchaseParty;
  note?: string;
  id?: string;
  now?: number;
}

const newId = (now: number) => `purchase-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

/** Validate and shape a new purchase record. Throws `PurchaseError('invalid')`. */
export function buildPurchase(input: PurchaseInput): Purchase {
  const now = input.now ?? Date.now();
  const item = String(input.item ?? '').trim();
  if (!item) throw new PurchaseError('invalid', 'Name what is being bought.');
  const tiers = normalizeTiers(input.tiers);
  if (!tiers.length) throw new PurchaseError('invalid', 'Give at least one price tier.');
  const currency = normalizeCurrency(input.currency);
  if (!currency) throw new PurchaseError('invalid', 'Name the currency.');
  const organizerId = String(input.organizer?.id ?? '').trim();
  if (!organizerId) throw new PurchaseError('invalid', 'A purchase needs an organizer.');
  let deadline: string | undefined;
  if (input.deadline) {
    const t = Date.parse(input.deadline);
    if (!Number.isFinite(t)) throw new PurchaseError('invalid', 'The deadline is not a date.');
    deadline = new Date(t).toISOString();
  }
  const stamp = new Date(now).toISOString();
  return {
    id: input.id ?? newId(now),
    title: String(input.title ?? '').trim() || item,
    item,
    ...(input.supplier?.trim() ? { supplier: input.supplier.trim() } : {}),
    unit: String(input.unit ?? '').trim() || 'unit',
    currency,
    tiers,
    ...(deadline ? { deadline } : {}),
    organizer: { id: organizerId, ...(input.organizer.name ? { name: String(input.organizer.name) } : {}) },
    status: 'open',
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    created: stamp,
    updated: stamp,
  };
}

/** Read a raw record as a purchase; null when it is not one. */
export function normalizePurchase(raw: unknown): Purchase | null {
  const r = raw as Partial<Purchase> | null;
  if (!r || typeof r !== 'object' || !r.id || !r.item) return null;
  const tiers = normalizeTiers(r.tiers);
  const status = PURCHASE_STATUSES.includes(r.status as PurchaseStatus) ? (r.status as PurchaseStatus) : 'open';
  return {
    ...(r as Purchase),
    id: String(r.id),
    title: String(r.title ?? r.item),
    unit: String(r.unit ?? 'unit'),
    currency: normalizeCurrency(String(r.currency ?? '')),
    tiers,
    status,
    organizer: { id: String(r.organizer?.id ?? ''), ...(r.organizer?.name ? { name: String(r.organizer.name) } : {}) },
  };
}

export function normalizePledge(raw: unknown): Pledge | null {
  const r = raw as Partial<Pledge> | null;
  if (!r || !r.purchaseId || !r.party) return null;
  const qty = Number(r.qty);
  return {
    id: String(r.id ?? pledgeId(String(r.purchaseId), String(r.party))),
    purchaseId: String(r.purchaseId),
    party: String(r.party),
    ...(r.name ? { name: String(r.name) } : {}),
    qty: Number.isFinite(qty) && qty > 0 ? qty : 0,
    at: String(r.at ?? ''),
  };
}

export const pledgeId = (purchaseId: string, party: string) => `${purchaseId}:${party}`;

export async function createPurchase(db: PurchaseStore, holonId: string, input: PurchaseInput): Promise<Purchase> {
  const purchase = buildPurchase(input);
  await db.put(holonId, PURCHASES_LENS, purchase);
  return purchase;
}

export interface PurchaseWithPledges {
  purchase: Purchase;
  pledges: Pledge[];
}

/** Every purchase on a holon with its pledges, newest first. */
export async function readPurchases(db: PurchaseStore, holonId: string): Promise<PurchaseWithPledges[]> {
  const [rawPurchases, rawPledges] = await Promise.all([
    db.getAll(holonId, PURCHASES_LENS).catch(() => []),
    db.getAll(holonId, PLEDGES_LENS).catch(() => []),
  ]);
  const pledges = (rawPledges ?? []).map(normalizePledge).filter((p): p is Pledge => !!p);
  return (rawPurchases ?? [])
    .map(normalizePurchase)
    .filter((p): p is Purchase => !!p)
    .sort((a, b) => (a.created < b.created ? 1 : -1))
    .map((purchase) => ({ purchase, pledges: pledges.filter((p) => p.purchaseId === purchase.id) }));
}

async function readOne(db: PurchaseStore, holonId: string, purchaseId: string): Promise<Purchase> {
  const purchase = normalizePurchase(await db.get(holonId, PURCHASES_LENS, purchaseId));
  if (!purchase) throw new PurchaseError('not-found', 'No such purchase.');
  return purchase;
}

/**
 * Pledge `qty` units (0 withdraws). Only while the purchase is open and its
 * deadline has not passed.
 */
export async function pledgeToPurchase(
  db: PurchaseStore,
  holonId: string,
  input: { purchaseId: string; party: PurchaseParty; qty: number; now?: number },
): Promise<Pledge> {
  const now = input.now ?? Date.now();
  const purchase = await readOne(db, holonId, input.purchaseId);
  if (purchase.status !== 'open') throw new PurchaseError('not-open', 'This purchase no longer takes pledges.');
  if (purchase.deadline && Date.parse(purchase.deadline) <= now) throw new PurchaseError('not-open', 'The deadline has passed.');
  const qty = Number(input.qty);
  if (!Number.isFinite(qty) || qty < 0) throw new PurchaseError('invalid', 'Pledge a quantity of zero or more.');
  const party = String(input.party?.id ?? '').trim();
  if (!party) throw new PurchaseError('invalid', 'Who is pledging?');
  const pledge: Pledge = {
    id: pledgeId(purchase.id, party),
    purchaseId: purchase.id,
    party,
    ...(input.party.name ? { name: String(input.party.name) } : {}),
    qty,
    at: new Date(now).toISOString(),
  };
  await db.put(holonId, PLEDGES_LENS, pledge);
  return pledge;
}

/** The expenses a close writes: one per pledger, fronted by `payer`, split with that pledger alone. */
export function purchaseExpenses(purchase: Purchase, lines: readonly SettlementLine[], payer: string, now: number = Date.now()): Expense[] {
  const out: Expense[] = [];
  for (const line of lines) {
    if (line.party === String(payer) || !(line.cost > 0)) continue;
    const e = createExpense({
      id: `purchase-${purchase.id}-${line.party}`,
      amount: line.cost,
      currency: purchase.currency,
      description: `${purchase.title}: ${line.qty} ${purchase.unit} at ${purchase.finalUnitPrice} ${purchase.currency} (shared purchase)`,
      paidBy: String(payer),
      splitWith: [line.party],
      now,
    });
    if (e) out.push({ ...e, purchaseId: purchase.id } as Expense);
  }
  return out;
}

export interface ClosePurchaseResult {
  purchase: Purchase;
  lines: SettlementLine[];
  expenses: Expense[];
}

/**
 * Close the pool: fix the quantity and the tier's price, and write one
 * expense per pledger (`writeExpenses`, default on). Only the organizer
 * (or a caller that already checked admin rights, `force`) closes; an order
 * below the minimum cannot close — cancel it instead.
 */
export async function closePurchase(
  db: PurchaseStore,
  holonId: string,
  input: { purchaseId: string; by: string; force?: boolean; writeExpenses?: boolean; now?: number },
): Promise<ClosePurchaseResult> {
  const now = input.now ?? Date.now();
  const purchase = await readOne(db, holonId, input.purchaseId);
  if (purchase.status !== 'open') throw new PurchaseError('not-open', 'This purchase is already closed.');
  if (!input.force && String(input.by) !== purchase.organizer.id) throw new PurchaseError('not-organizer', 'Only the organizer closes a purchase.');
  const pledges = ((await db.getAll(holonId, PLEDGES_LENS).catch(() => [])) ?? []).map(normalizePledge).filter((p): p is Pledge => !!p);
  const summary = summarizePurchase(purchase, pledges, now);
  if (!summary.minimumReached || summary.unitPrice == null) {
    throw new PurchaseError('below-minimum', 'The pledges do not reach the minimum order yet.');
  }
  const closed: Purchase = {
    ...purchase,
    status: 'closed',
    finalQty: summary.totalQty,
    finalUnitPrice: summary.unitPrice,
    closedAt: new Date(now).toISOString(),
    updated: new Date(now).toISOString(),
  };
  const lines = settlementLines(pledges, summary.unitPrice, purchase.id);
  const expenses = input.writeExpenses === false ? [] : purchaseExpenses(closed, lines, purchase.organizer.id, now);
  for (const e of expenses) await db.put(holonId, 'expenses', e);
  await db.put(holonId, PURCHASES_LENS, closed);
  return { purchase: closed, lines, expenses };
}

/** Move a closed purchase along (ordered → delivered), or cancel an open/closed one. */
export async function setPurchaseStatus(
  db: PurchaseStore,
  holonId: string,
  input: { purchaseId: string; status: Extract<PurchaseStatus, 'ordered' | 'delivered' | 'cancelled'>; by: string; force?: boolean; now?: number },
): Promise<Purchase> {
  const now = input.now ?? Date.now();
  const purchase = await readOne(db, holonId, input.purchaseId);
  if (!input.force && String(input.by) !== purchase.organizer.id) throw new PurchaseError('not-organizer', 'Only the organizer changes a purchase.');
  const allowed: Record<PurchaseStatus, PurchaseStatus[]> = {
    open: ['cancelled'],
    closed: ['ordered', 'cancelled'],
    ordered: ['delivered'],
    delivered: [],
    cancelled: [],
  };
  if (!allowed[purchase.status].includes(input.status)) {
    throw new PurchaseError('invalid', `A ${purchase.status} purchase cannot become ${input.status}.`);
  }
  const next: Purchase = { ...purchase, status: input.status, updated: new Date(now).toISOString() };
  await db.put(holonId, PURCHASES_LENS, next);
  return next;
}
