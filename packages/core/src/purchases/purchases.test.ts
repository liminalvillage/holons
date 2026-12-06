// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  PLEDGES_LENS,
  PURCHASES_LENS,
  PurchaseError,
  buildPurchase,
  closePurchase,
  createPurchase,
  livePledges,
  nextTier,
  normalizeTiers,
  pledgeToPurchase,
  readPurchases,
  setPurchaseStatus,
  summarizePurchase,
  tierFor,
  type Pledge,
  type PurchaseStore,
} from './index.js';

const T0 = Date.parse('2026-12-01T10:00:00Z');
const TIERS = [
  { minQty: 10, unitPrice: 5 },
  { minQty: 50, unitPrice: 4 },
  { minQty: 100, unitPrice: 3.5 },
];

function memoryStore(): PurchaseStore & { data: Map<string, Map<string, unknown>> } {
  const data = new Map<string, Map<string, unknown>>();
  const lens = (h: string, l: string) => {
    const k = `${h}/${l}`;
    if (!data.has(k)) data.set(k, new Map());
    return data.get(k)!;
  };
  return {
    data,
    async put(h, l, v) {
      lens(h, l).set(String((v as { id: string }).id), structuredClone(v));
    },
    async get(h, l, key) {
      return lens(h, l).get(String(key)) ?? null;
    },
    async getAll(h, l) {
      return [...lens(h, l).values()];
    },
  };
}

const pledge = (party: string, qty: number, at = '2026-12-01T11:00:00Z', purchaseId = 'p1'): Pledge => ({
  id: `${purchaseId}:${party}`,
  purchaseId,
  party,
  qty,
  at,
});

describe('tiers', () => {
  it('normalizes: drops junk, sorts, keeps the cheaper price for a repeated quantity', () => {
    expect(
      normalizeTiers([{ minQty: 50, unitPrice: 4 }, { minQty: 10, unitPrice: 5 }, { minQty: 50, unitPrice: 3.9 }, { minQty: -1, unitPrice: 1 }, { minQty: 5, unitPrice: 0 }, null]),
    ).toEqual([
      { minQty: 10, unitPrice: 5 },
      { minQty: 50, unitPrice: 3.9 },
    ]);
    expect(normalizeTiers('nope')).toEqual([]);
  });

  it('picks the reached tier and the next one', () => {
    expect(tierFor(TIERS, 9)).toBeNull();
    expect(tierFor(TIERS, 10)).toEqual(TIERS[0]);
    expect(tierFor(TIERS, 99)).toEqual(TIERS[1]);
    expect(tierFor(TIERS, 500)).toEqual(TIERS[2]);
    expect(nextTier(TIERS, 42)).toEqual({ tier: TIERS[1], missing: 8 });
    expect(nextTier(TIERS, 100)).toBeNull();
  });
});

describe('summarizePurchase', () => {
  const purchase = buildPurchase({ id: 'p1', item: 'Coffee beans', unit: 'kg', currency: 'EUR', tiers: TIERS, organizer: { id: 'ada' }, now: T0 });

  it('pools pledges: one price for everyone, savings against ordering alone', () => {
    const s = summarizePurchase(purchase, [pledge('ada', 20), pledge('bob', 25), pledge('cy', 10)], T0);
    expect(s).toMatchObject({ totalQty: 55, pledgers: 3, unitPrice: 4, basePrice: 5, savings: 55, savingsPct: 20, minimumReached: true, phase: 'pooling' });
    expect(s.next).toEqual({ tier: TIERS[2], missing: 45 });
  });

  it('a party\'s latest pledge wins and zero withdraws', () => {
    const live = livePledges([pledge('bob', 25, '2026-12-01T11:00:00Z'), pledge('bob', 0, '2026-12-01T12:00:00Z'), pledge('ada', 3)]);
    expect(live.map((p) => [p.party, p.qty])).toEqual([['ada', 3]]);
    expect(summarizePurchase(purchase, live, T0)).toMatchObject({ totalQty: 3, unitPrice: null, minimumReached: false, phase: 'below-minimum', savings: 0 });
  });

  it('ignores pledges to other purchases and reports a passed deadline', () => {
    const dated = { ...purchase, deadline: '2026-12-02T00:00:00Z' };
    const s = summarizePurchase(dated, [pledge('ada', 50), pledge('bob', 500, undefined, 'other')], Date.parse('2026-12-03T00:00:00Z'));
    expect(s).toMatchObject({ totalQty: 50, phase: 'deadline-passed' });
  });
});

describe('buildPurchase', () => {
  it('refuses a purchase with no item, no tiers or no organizer', () => {
    expect(() => buildPurchase({ item: '', currency: 'eur', tiers: TIERS, organizer: { id: 'a' } })).toThrow(PurchaseError);
    expect(() => buildPurchase({ item: 'x', currency: 'eur', tiers: [], organizer: { id: 'a' } })).toThrow(/tier/);
    expect(() => buildPurchase({ item: 'x', currency: 'eur', tiers: TIERS, organizer: { id: '' } })).toThrow(/organizer/);
    expect(() => buildPurchase({ item: 'x', currency: 'eur', tiers: TIERS, organizer: { id: 'a' }, deadline: 'soon' })).toThrow(/date/);
  });
});

describe('the store flow', () => {
  it('open → pledge → close writes one expense per other pledger, fronted by the organizer', async () => {
    const db = memoryStore();
    const p = await createPurchase(db, 'org', { id: 'p1', title: 'Coffee for Q1', item: 'Coffee beans', unit: 'kg', currency: 'EUR', tiers: TIERS, organizer: { id: 'ada', name: 'Ada' }, now: T0 });
    await pledgeToPurchase(db, 'org', { purchaseId: p.id, party: { id: 'ada' }, qty: 20, now: T0 + 1 });
    await pledgeToPurchase(db, 'org', { purchaseId: p.id, party: { id: 'bob', name: 'Bob' }, qty: 25, now: T0 + 2 });
    await pledgeToPurchase(db, 'org', { purchaseId: p.id, party: { id: 'cy' }, qty: 10, now: T0 + 3 });
    expect(db.data.get(`org/${PLEDGES_LENS}`)?.size).toBe(3);

    await expect(closePurchase(db, 'org', { purchaseId: p.id, by: 'bob' })).rejects.toMatchObject({ code: 'not-organizer' });
    const res = await closePurchase(db, 'org', { purchaseId: p.id, by: 'ada', now: T0 + 10 });
    expect(res.purchase).toMatchObject({ status: 'closed', finalQty: 55, finalUnitPrice: 4 });
    expect(res.lines.map((l) => [l.party, l.cost])).toEqual([['ada', 80], ['bob', 100], ['cy', 40]]);
    expect(res.expenses.map((e) => [e.id, e.amount, e.paidBy, e.splitWith, e.currency])).toEqual([
      ['purchase-p1-bob', 100, 'ada', ['bob'], 'eur'],
      ['purchase-p1-cy', 40, 'ada', ['cy'], 'eur'],
    ]);
    expect(db.data.get('org/expenses')?.size).toBe(2);

    await expect(pledgeToPurchase(db, 'org', { purchaseId: p.id, party: { id: 'dan' }, qty: 5 })).rejects.toMatchObject({ code: 'not-open' });
    const [read] = await readPurchases(db, 'org');
    expect(summarizePurchase(read.purchase, read.pledges)).toMatchObject({ phase: 'closed', totalQty: 55, unitPrice: 4, savings: 55 });

    await setPurchaseStatus(db, 'org', { purchaseId: p.id, status: 'ordered', by: 'ada' });
    await expect(setPurchaseStatus(db, 'org', { purchaseId: p.id, status: 'cancelled', by: 'ada' })).rejects.toMatchObject({ code: 'invalid' });
    expect((await setPurchaseStatus(db, 'org', { purchaseId: p.id, status: 'delivered', by: 'ada' })).status).toBe('delivered');
  });

  it('cannot close below the minimum order, and refuses pledges past the deadline', async () => {
    const db = memoryStore();
    const p = await createPurchase(db, 'org', { id: 'p2', item: 'Paper', currency: 'eur', tiers: TIERS, organizer: { id: 'ada' }, deadline: '2026-12-02T00:00:00Z', now: T0 });
    await pledgeToPurchase(db, 'org', { purchaseId: p.id, party: { id: 'bob' }, qty: 4, now: T0 });
    await expect(closePurchase(db, 'org', { purchaseId: p.id, by: 'ada', now: T0 })).rejects.toMatchObject({ code: 'below-minimum' });
    await expect(
      pledgeToPurchase(db, 'org', { purchaseId: p.id, party: { id: 'cy' }, qty: 40, now: Date.parse('2026-12-02T00:00:01Z') }),
    ).rejects.toMatchObject({ code: 'not-open' });
    expect((await db.get('org', PURCHASES_LENS, 'p2')) as { status: string }).toMatchObject({ status: 'open' });
  });
});
