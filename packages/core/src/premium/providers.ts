// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * How a payment becomes a grant, per provider (pure). The surfaces only
 * move bytes: the Telegram bot hands over a `successful_payment`, the web
 * server a verified Stripe event; what they mean is decided here.
 *
 * Telegram Stars — a subscription invoice link (`createInvoiceLink` with
 *   `subscription_period` 30 days, currency XTR) whose payload names the
 *   holon. Every renewal arrives as a new `successful_payment` with its own
 *   charge id and `subscription_expiration_date`.
 * Neither records who paid: grants are public relay events.
 *
 * Stripe — a Checkout Session in subscription mode with the holon in the
 *   subscription's metadata; every paid invoice (`invoice.paid`) is one
 *   period, its line's `period.end` the grant's end. A one-time Checkout
 *   payment (`checkout.session.completed`, mode payment) buys one period.
 */

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { DAY_MS, PREMIUM_PERIOD_DAYS } from './grants.js';
import type { GrantDaysInput } from './store.js';

// ── Telegram Stars ─────────────────────────────────────────────────────

/** Telegram's currency code for Stars. */
export const STARS_CURRENCY = 'XTR';
/** Telegram's only subscription period (seconds). */
export const STARS_SUBSCRIPTION_PERIOD = 30 * 24 * 60 * 60;
const STARS_PREFIX = 'premium:';

/** The invoice payload for `holon` (Telegram allows 1–128 bytes). */
export function starsPayload(holon: string): string {
  const p = `${STARS_PREFIX}${String(holon).trim()}`;
  if (p.length > 128 || p === STARS_PREFIX) throw new Error('starsPayload: bad holon id');
  return p;
}

/** The holon an invoice payload names, or null when it is not a premium invoice. */
export function parseStarsPayload(payload: unknown): string | null {
  const s = typeof payload === 'string' ? payload : '';
  if (!s.startsWith(STARS_PREFIX)) return null;
  const holon = s.slice(STARS_PREFIX.length).trim();
  return holon && /^[A-Za-z0-9_\-:.]{1,120}$/.test(holon) ? holon : null;
}

/** The fields of Telegram's `SuccessfulPayment` this needs. */
export interface StarsPayment {
  currency: string;
  total_amount: number;
  invoice_payload: string;
  telegram_payment_charge_id: string;
  subscription_expiration_date?: number;
  is_recurring?: boolean;
  is_first_recurring?: boolean;
}

/**
 * The grant a Stars payment buys, or null when it is not one of ours (another
 * invoice, another currency). The payer is NOT recorded: grants are public
 * relay events, and who paid for a group is nobody else's business (the
 * charge id lets the operator find the payment in Telegram if needed).
 */
export function starsGrant(p: StarsPayment, now: number = Date.now()): GrantDaysInput | null {
  const holon = parseStarsPayload(p?.invoice_payload);
  if (!holon || p.currency !== STARS_CURRENCY || !p.telegram_payment_charge_id) return null;
  const until = typeof p.subscription_expiration_date === 'number' ? p.subscription_expiration_date * 1000 : undefined;
  return {
    holon,
    source: 'stars',
    ref: String(p.telegram_payment_charge_id),
    ...(until && until > now ? { until } : { days: PREMIUM_PERIOD_DAYS }),
    amount: p.total_amount,
    currency: 'xtr',
    ...(p.is_recurring || until ? { recurring: true } : {}),
    now,
  };
}

// ── Stripe ─────────────────────────────────────────────────────────────

/**
 * Verify a `Stripe-Signature` header over the raw body (Stripe's scheme:
 * HMAC-SHA256 of `${t}.${body}` under the endpoint secret, any `v1`
 * matching, timestamp within `toleranceSec`).
 */
export function verifyStripeSignature(
  body: string,
  header: string | null | undefined,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
  toleranceSec = 300
): boolean {
  if (!header || !secret) return false;
  let t: number | null = null;
  const sigs: string[] = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2).map((x) => x?.trim());
    if (k === 't' && v && /^\d+$/.test(v)) t = Number(v);
    else if (k === 'v1' && v) sigs.push(v.toLowerCase());
  }
  if (t === null || !sigs.length || Math.abs(nowSec - t) > toleranceSec) return false;
  const enc = new TextEncoder();
  const expected = bytesToHex(hmac(sha256, enc.encode(secret), enc.encode(`${t}.${body}`)));
  return sigs.some((s) => timingSafeEqualHex(s, expected));
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The holon an invoice names: subscription metadata (old and new API shapes), else a line's. */
function invoiceHolon(inv: Obj): string {
  const fromMeta = (m: unknown) => text(obj(m).holon).trim();
  const lines = (obj(inv.lines).data as unknown[]) ?? [];
  return (
    fromMeta(obj(inv.subscription_details).metadata) ||
    fromMeta(obj(obj(inv.parent).subscription_details).metadata) ||
    fromMeta(inv.metadata) ||
    lines.map((l) => fromMeta(obj(l).metadata)).find(Boolean) ||
    ''
  );
}

/**
 * The grant a verified Stripe event buys, or null when the event is not a
 * premium payment (other events are acknowledged and ignored).
 */
export function stripeGrant(event: unknown, now: number = Date.now()): GrantDaysInput | null {
  const e = obj(event);
  const o = obj(obj(e.data).object);
  if (e.type === 'invoice.paid' || e.type === 'invoice.payment_succeeded') {
    const holon = invoiceHolon(o);
    const id = text(o.id);
    if (!holon || !id || o.paid === false) return null;
    const lines = ((obj(o.lines).data as unknown[]) ?? []).map(obj);
    const ends = lines.map((l) => Number(obj(l.period).end)).filter((n) => Number.isFinite(n) && n > 0);
    const until = ends.length ? Math.max(...ends) * 1000 : undefined;
    return {
      holon,
      source: 'stripe',
      ref: id,
      ...(until && until > now ? { until } : { days: PREMIUM_PERIOD_DAYS }),
      amount: Number(o.amount_paid ?? 0) / 100,
      currency: text(o.currency).toLowerCase() || undefined,
      recurring: true,
      now,
    };
  }
  if (e.type === 'checkout.session.completed' && o.mode === 'payment' && o.payment_status === 'paid') {
    const holon = text(obj(o.metadata).holon).trim() || text(o.client_reference_id).trim();
    const id = text(o.id);
    if (!holon || !id) return null;
    return {
      holon,
      source: 'stripe',
      ref: id,
      days: PREMIUM_PERIOD_DAYS,
      amount: Number(o.amount_total ?? 0) / 100,
      currency: text(o.currency).toLowerCase() || undefined,
      now,
    };
  }
  return null;
}

/**
 * The form body of a Stripe Checkout Session for `holon`'s premium
 * (`POST /v1/checkout/sessions`). Subscription mode with a recurring price;
 * the holon rides on the subscription, so every renewal invoice names it.
 */
export function stripeCheckoutForm(input: {
  holon: string;
  priceId: string;
  successUrl: string;
  cancelUrl: string;
  mode?: 'subscription' | 'payment';
}): URLSearchParams {
  const f = new URLSearchParams();
  const mode = input.mode ?? 'subscription';
  f.set('mode', mode);
  f.set('line_items[0][price]', input.priceId);
  f.set('line_items[0][quantity]', '1');
  f.set('client_reference_id', input.holon);
  f.set('metadata[holon]', input.holon);
  if (mode === 'subscription') f.set('subscription_data[metadata][holon]', input.holon);
  f.set('success_url', input.successUrl);
  f.set('cancel_url', input.cancelUrl);
  f.set('allow_promotion_codes', 'true');
  return f;
}

/** One period in ms, for surfaces that show "30 days". */
export const PREMIUM_PERIOD_MS = PREMIUM_PERIOD_DAYS * DAY_MS;
