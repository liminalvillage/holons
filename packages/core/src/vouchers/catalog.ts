// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * What a voucher is: a named Flows unit an issuer holon declares.
 *
 * The declaration (`vouchers` lens, keyed by unit) says what the unit means —
 * its name, what one is worth, until when it is honoured. The value itself
 * lives where every Flows value lives: a directed MINT opens it for a holder,
 * a TRANSFER passes it on, a CLAIM redeems it, all in the issuer's signed
 * logs. Nothing is bearer and nothing converts.
 */

import { normalizeCurrency } from '../expenses/index.js';

export const VOUCHERS_LENS = 'vouchers';

/** Voucher units: a letter, then 1–11 letters or digits (MEAL, GIFT25, ACMEFUEL). */
export const VOUCHER_UNIT_RE = /^[A-Z][A-Z0-9]{1,11}$/;

export interface VoucherDef {
  /** The unit; also the record key. */
  id: string;
  unit: string;
  name: string;
  /** The holon whose logs carry it. */
  issuer: string;
  /** What one voucher is worth, when it stands for money. */
  faceValue?: number;
  currency?: string;
  description?: string;
  /** Last day it is honoured (YYYY-MM-DD, inclusive). */
  expiresOn?: string;
  created: string;
  createdBy?: string;
}

export class VoucherError extends Error {
  constructor(
    public code: 'invalid' | 'expired' | 'unknown' | 'over' | 'self',
    message: string,
  ) {
    super(message);
    this.name = 'VoucherError';
  }
}

export const voucherUnit = (u: unknown) => String(u ?? '').trim().toUpperCase();

export interface VoucherDefInput {
  unit: string;
  name?: string;
  issuer: string;
  faceValue?: number | null;
  currency?: string | null;
  description?: string | null;
  expiresOn?: string | null;
  createdBy?: string;
  now?: number;
}

/** Validate and shape a declaration. Throws `VoucherError('invalid')`. */
export function buildVoucherDef(input: VoucherDefInput): VoucherDef {
  const unit = voucherUnit(input.unit);
  if (!VOUCHER_UNIT_RE.test(unit)) {
    throw new VoucherError('invalid', 'A voucher code is 2–12 letters or digits, starting with a letter (MEAL, GIFT25).');
  }
  const issuer = String(input.issuer ?? '').trim();
  if (!issuer) throw new VoucherError('invalid', 'A voucher needs an issuer.');
  const face = input.faceValue == null || input.faceValue === ('' as unknown) ? null : Number(input.faceValue);
  if (face != null && (!Number.isFinite(face) || face <= 0)) throw new VoucherError('invalid', 'The face value must be positive.');
  const currency = input.currency ? normalizeCurrency(input.currency) : '';
  if (face != null && !currency) throw new VoucherError('invalid', 'Name the currency of the face value.');
  const expiresOn = String(input.expiresOn ?? '').trim();
  if (expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) throw new VoucherError('invalid', 'The expiry is a date (YYYY-MM-DD).');
  return {
    id: unit,
    unit,
    name: String(input.name ?? '').trim() || unit,
    issuer,
    ...(face != null ? { faceValue: Math.round(face * 100) / 100, currency } : {}),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    ...(expiresOn ? { expiresOn } : {}),
    created: new Date(input.now ?? Date.now()).toISOString(),
    ...(input.createdBy ? { createdBy: String(input.createdBy) } : {}),
  };
}

/** Read a raw record as a declaration; null when it is not one. */
export function normalizeVoucherDef(raw: unknown, issuer?: string): VoucherDef | null {
  const r = raw as Partial<VoucherDef> | null;
  if (!r || typeof r !== 'object') return null;
  const unit = voucherUnit(r.unit ?? r.id);
  if (!VOUCHER_UNIT_RE.test(unit)) return null;
  const owner = String(r.issuer ?? issuer ?? '').trim();
  if (!owner) return null;
  const face = Number(r.faceValue);
  return {
    id: unit,
    unit,
    name: String(r.name ?? '').trim() || unit,
    issuer: owner,
    ...(Number.isFinite(face) && face > 0 ? { faceValue: face, currency: normalizeCurrency(String(r.currency ?? '')) } : {}),
    ...(r.description ? { description: String(r.description) } : {}),
    ...(r.expiresOn ? { expiresOn: String(r.expiresOn) } : {}),
    created: String(r.created ?? ''),
    ...(r.createdBy ? { createdBy: String(r.createdBy) } : {}),
  };
}

/** Past its last day, in the viewer's local calendar. */
export function isVoucherExpired(def: Pick<VoucherDef, 'expiresOn'>, now: number = Date.now()): boolean {
  if (!def.expiresOn) return false;
  const d = new Date(now);
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return today > def.expiresOn;
}
