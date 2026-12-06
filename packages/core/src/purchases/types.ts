// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/** The lens pooled purchases live in, one record per purchase. */
export const PURCHASES_LENS = 'purchases';
/**
 * The lens pledges live in, one record per (purchase, party): two people
 * pledging at once never write the same record, so neither pledge is lost.
 */
export const PLEDGES_LENS = 'purchase_pledges';

/** From `minQty` units in total upward, every unit costs `unitPrice`. */
export interface PriceTier {
  minQty: number;
  unitPrice: number;
}

export type PurchaseStatus = 'open' | 'closed' | 'ordered' | 'delivered' | 'cancelled';
export const PURCHASE_STATUSES: readonly PurchaseStatus[] = ['open', 'closed', 'ordered', 'delivered', 'cancelled'];

export interface PurchaseParty {
  id: string;
  name?: string;
}

export interface Purchase {
  id: string;
  title: string;
  /** What is bought, as the supplier lists it. */
  item: string;
  /** The supplier's name (free text) or holon id. */
  supplier?: string;
  /** The counted unit: kg, box, licence, seat. */
  unit: string;
  /** Money unit the tiers are priced in (normalized, lowercase). */
  currency: string;
  /** Price tiers, sorted by `minQty`; the first one's `minQty` is the minimum order. */
  tiers: PriceTier[];
  /** Pledges close at this instant (ISO). Optional: the organizer may close by hand. */
  deadline?: string;
  organizer: PurchaseParty;
  status: PurchaseStatus;
  note?: string;
  created: string;
  updated: string;
  /** Set on close: the quantity and price the order went out at. */
  finalQty?: number;
  finalUnitPrice?: number;
  closedAt?: string;
}

export interface Pledge {
  /** `${purchaseId}:${party}`. */
  id: string;
  purchaseId: string;
  party: string;
  name?: string;
  /** Units pledged; 0 means withdrawn. */
  qty: number;
  at: string;
}
