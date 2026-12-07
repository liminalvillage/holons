// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { createSecretCustody } from '../auth/custody.js';
import { createHoloSphere } from '../holosphere/factory.js';
import { signerFromSecretKey } from '../holosphere/signers.js';
import {
  DAY_MS,
  aiAllowed,
  createPremiumChecker,
  foldPremium,
  grantPremiumDays,
  nextPeriod,
  parseStarsPayload,
  premiumMode,
  premiumStatus,
  readPremium,
  revokePremium,
  starsGrant,
  starsPayload,
  stripeCheckoutForm,
  stripeGrant,
  verifyStripeSignature,
  billingAuthorities,
  billingSigner,
  writePremiumGrant,
  type PremiumEntry,
} from './index.js';

const BILLING = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const T0 = Date.UTC(2026, 11, 1);

const grant = (over: Record<string, unknown> = {}) => ({
  t: 'grant',
  holon: '-100',
  source: 'stars',
  ref: 'ch1',
  from: T0,
  until: T0 + 30 * DAY_MS,
  ...over,
});
const entry = (item: unknown, pubkey = BILLING, created_at = 1): PremiumEntry => ({ pubkey, created_at, item });

describe('foldPremium', () => {
  it('counts only the billing key', () => {
    const g = foldPremium([entry(grant()), entry(grant({ ref: 'forged', until: null }), OTHER)], [BILLING]);
    expect(g.get('-100')!.map((x) => x.ref)).toEqual(['ch1']);
  });

  it('is idempotent per (source, ref): the first entry wins', () => {
    const g = foldPremium([entry(grant(), BILLING, 1), entry(grant({ until: T0 + 90 * DAY_MS }), BILLING, 2)], [BILLING]);
    expect(g.get('-100')).toHaveLength(1);
    expect(g.get('-100')![0].until).toBe(T0 + 30 * DAY_MS);
  });

  it('drops malformed records', () => {
    const g = foldPremium(
      [entry(grant({ source: 'gift' })), entry(grant({ until: T0 - 1 })), entry({ t: 'grant' }), entry(null)],
      [BILLING]
    );
    expect(g.size).toBe(0);
  });

  it('a revocation cuts its grant short', () => {
    const g = foldPremium(
      [entry(grant()), entry({ t: 'revoke', holon: '-100', source: 'stars', ref: 'ch1', at: T0 + DAY_MS }, BILLING, 2)],
      [BILLING]
    );
    const s = premiumStatus('-100', g.get('-100')!, T0 + 2 * DAY_MS);
    expect(s.active).toBe(false);
    expect(premiumStatus('-100', g.get('-100')!, T0 + 1).active).toBe(true);
  });
});

describe('premiumStatus', () => {
  it('is inactive with no grants, and after the period', () => {
    expect(premiumStatus('-100', [], T0).active).toBe(false);
    const g = foldPremium([entry(grant())], [BILLING]).get('-100')!;
    expect(premiumStatus('-100', g, T0 + 31 * DAY_MS).active).toBe(false);
  });

  it('back-to-back periods read as one stretch', () => {
    const g = foldPremium(
      [entry(grant()), entry(grant({ ref: 'ch2', from: T0 + 30 * DAY_MS, until: T0 + 60 * DAY_MS }), BILLING, 2)],
      [BILLING]
    ).get('-100')!;
    const s = premiumStatus('-100', g, T0 + DAY_MS);
    expect(s.active).toBe(true);
    expect(s.until).toBe(T0 + 60 * DAY_MS);
  });

  it('a comp with no end reads as no end', () => {
    const g = foldPremium([entry(grant()), entry(grant({ source: 'comp', ref: 'x', until: null }), BILLING, 2)], [BILLING]).get('-100')!;
    const s = premiumStatus('-100', g, T0 + DAY_MS);
    expect(s.until).toBeNull();
    expect(s.source).toBe('comp');
  });
});

describe('nextPeriod', () => {
  it('starts now when lapsed, at the end when active', () => {
    expect(nextPeriod(null, 30, T0)).toEqual({ from: T0, until: T0 + 30 * DAY_MS });
    const active = { holon: 'h', active: true, until: T0 + 5 * DAY_MS, grants: [] };
    expect(nextPeriod(active, 30, T0)).toEqual({ from: T0 + 5 * DAY_MS, until: T0 + 35 * DAY_MS });
  });
});

describe('premiumMode / aiAllowed', () => {
  it('defaults to off, which lets everyone in', () => {
    expect(premiumMode(undefined)).toBe('off');
    expect(premiumMode('required')).toBe('required');
    expect(premiumMode('ON')).toBe('required');
    expect(aiAllowed('off', null)).toBe(true);
    expect(aiAllowed('required', null)).toBe(false);
    expect(aiAllowed('required', { active: true })).toBe(true);
  });
});

describe('Telegram Stars', () => {
  it('round-trips the payload and rejects others', () => {
    expect(parseStarsPayload(starsPayload('-1001234'))).toBe('-1001234');
    expect(parseStarsPayload('donation:x')).toBeNull();
    expect(parseStarsPayload('premium:')).toBeNull();
    expect(parseStarsPayload('premium:a b')).toBeNull();
  });

  it('a subscription payment grants until its expiration date', () => {
    const g = starsGrant(
      {
        currency: 'XTR',
        total_amount: 250,
        invoice_payload: starsPayload('-100'),
        telegram_payment_charge_id: 'tg1',
        subscription_expiration_date: Math.floor((T0 + 30 * DAY_MS) / 1000),
        is_recurring: true,
      },
      T0
    )!;
    expect(g).toMatchObject({ holon: '-100', source: 'stars', ref: 'tg1', until: T0 + 30 * DAY_MS, recurring: true });
    expect(g.by).toBeUndefined();
  });

  it('ignores other currencies and payloads', () => {
    const base = { currency: 'XTR', total_amount: 1, invoice_payload: starsPayload('-1'), telegram_payment_charge_id: 'x' };
    expect(starsGrant({ ...base, currency: 'EUR' })).toBeNull();
    expect(starsGrant({ ...base, invoice_payload: 'other' })).toBeNull();
  });
});

describe('Stripe', () => {
  const secret = 'whsec_test';
  const sign = (body: string, t: number) =>
    `t=${t},v1=${bytesToHex(hmac(sha256, new TextEncoder().encode(secret), new TextEncoder().encode(`${t}.${body}`)))}`;

  it('verifies the signature, the secret and the clock', () => {
    const body = '{"id":"evt_1"}';
    expect(verifyStripeSignature(body, sign(body, 1000), secret, 1000)).toBe(true);
    expect(verifyStripeSignature(body + ' ', sign(body, 1000), secret, 1000)).toBe(false);
    expect(verifyStripeSignature(body, sign(body, 1000), 'whsec_other', 1000)).toBe(false);
    expect(verifyStripeSignature(body, sign(body, 1000), secret, 2000)).toBe(false);
    expect(verifyStripeSignature(body, null, secret, 1000)).toBe(false);
  });

  it('a paid invoice grants its period, holon from the subscription metadata (both API shapes)', () => {
    const inv = (meta: Record<string, unknown>) => ({
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_1',
          customer: 'cus_1',
          amount_paid: 900,
          currency: 'EUR',
          lines: { data: [{ period: { start: T0 / 1000, end: (T0 + 30 * DAY_MS) / 1000 } }] },
          ...meta,
        },
      },
    });
    const old = stripeGrant(inv({ subscription_details: { metadata: { holon: 'h1' } } }), T0)!;
    expect(old).toMatchObject({ holon: 'h1', source: 'stripe', ref: 'in_1', until: T0 + 30 * DAY_MS, amount: 9, currency: 'eur' });
    expect(old.by).toBeUndefined();
    const neu = stripeGrant(inv({ parent: { subscription_details: { metadata: { holon: 'h2' } } } }), T0)!;
    expect(neu.holon).toBe('h2');
    expect(stripeGrant(inv({}), T0)).toBeNull();
    expect(stripeGrant({ type: 'customer.created', data: { object: {} } })).toBeNull();
  });

  it('builds a subscription checkout that carries the holon', () => {
    const f = stripeCheckoutForm({ holon: 'h1', priceId: 'price_1', successUrl: 'https://a/ok', cancelUrl: 'https://a/no' });
    expect(f.get('mode')).toBe('subscription');
    expect(f.get('subscription_data[metadata][holon]')).toBe('h1');
    expect(f.get('line_items[0][price]')).toBe('price_1');
  });
});

describe('on a holosphere', () => {
  const custody = createSecretCustody({ secret: 'test-derivation-secret' });
  const fresh = () => createHoloSphere({ appName: 'premium-test', store: { adapter: 'memory' } });

  it('the billing key is shared by every server and the only authority', async () => {
    const signer = await billingSigner(custody);
    expect(await billingAuthorities(custody)).toEqual([signer.pubkey]);
    expect(await billingAuthorities(null, { PREMIUM_AUTHORITIES: `${OTHER}, nope` })).toEqual([OTHER]);
    expect((await billingSigner(createSecretCustody({ secret: 'test-derivation-secret' }))).pubkey).toBe(signer.pubkey);
  });

  it('grants, refuses forged grants, stacks paid periods, dedupes payments, revokes', async () => {
    const hs = fresh();
    const signer = await billingSigner(custody);
    const auth = [signer.pubkey];
    // A forged grant by someone else's key does not count.
    const forger = signerFromSecretKey('1'.repeat(64));
    await writePremiumGrant(hs, { holon: 'h', source: 'comp', ref: 'me', from: T0, until: null }, { signer: forger });
    expect((await readPremium(hs, 'h', auth, T0 + 1)).active).toBe(false);

    const first = await grantPremiumDays(hs, { holon: 'h', source: 'stars', ref: 'c1', now: T0 }, { signer });
    expect(first.duplicate).toBe(false);
    const again = await grantPremiumDays(hs, { holon: 'h', source: 'stars', ref: 'c1', now: T0 + DAY_MS }, { signer });
    expect(again.duplicate).toBe(true);
    // Paying early stacks.
    await grantPremiumDays(hs, { holon: 'h', source: 'stripe', ref: 'in_1', now: T0 + DAY_MS }, { signer });
    const s = await readPremium(hs, 'h', auth, T0 + 2 * DAY_MS);
    expect(s.active).toBe(true);
    expect(s.until).toBe(T0 + 60 * DAY_MS);

    const n = await revokePremium(hs, 'h', { signer, now: T0 + 3 * DAY_MS });
    expect(n).toBe(2);
    expect((await readPremium(hs, 'h', auth, T0 + 4 * DAY_MS)).active).toBe(false);
  });

  it('the checker lets everyone in when off and asks the log when required', async () => {
    const hs = fresh();
    const signer = await billingSigner(custody);
    const off = createPremiumChecker(hs, { mode: 'off', authorities: [] });
    expect(await off.allowed('anything')).toBe(true);
    let now = T0;
    const on = createPremiumChecker(hs, { mode: 'required', authorities: [signer.pubkey], now: () => now });
    expect(await on.allowed('h')).toBe(false);
    await grantPremiumDays(hs, { holon: 'h', source: 'comp', ref: 'op', days: null, now }, { signer });
    expect(await on.allowed('h')).toBe(false); // cached for a minute
    on.invalidate();
    expect(await on.allowed('h')).toBe(true);
    now += 365 * DAY_MS;
    on.invalidate();
    expect(await on.allowed('h')).toBe(true);
    expect(await on.allowed('other')).toBe(false);
  });
});
