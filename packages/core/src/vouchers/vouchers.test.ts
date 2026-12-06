// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { bootstrapActors } from '../protocol/membership.js';
import { signedEntry, testKey } from '../protocol/testing.js';
import { buildClaimVerdict, foldClaims, foldMints } from '../flows/index.js';
import {
  REDEEM_MEMO,
  VoucherError,
  balanceOf,
  buildSwap,
  buildVoucherBook,
  buildVoucherDef,
  giveVoucher,
  holdingsOf,
  isVoucherExpired,
  issueVoucher,
  normalizeVoucherDef,
  redeemVoucher,
  swapLeg,
  swapState,
  voucherPartyOf,
  voucherRights,
  type VoucherAppend,
} from './index.js';

const T0 = 1_765_000_000; // 2025-12-06
const at = (s: number) => (T0 + s) * 1000;

// Acme issues MEAL; ada and bob are its members, tre its ambassador.
const acmeKey = testKey();
const tre = testKey();
const ada = testKey();
const bob = testKey();
const parties = new Map<string, string>([[ada.pk, 'ada'], [bob.pk, 'bob'], [tre.pk, 'tre']]);
const partyOf = (pk: string) => parties.get(pk) ?? null;
const acmeActors = () => bootstrapActors({ members: [ada.pk, bob.pk], ambassadors: [tre.pk, acmeKey.pk], genesis: acmeKey.pk });

const MEAL = buildVoucherDef({ unit: 'meal', name: 'Lunch voucher', issuer: 'acme', faceValue: 8, currency: 'EUR', now: at(0) });

function signed(sk: Uint8Array, move: VoucherAppend, s: number) {
  const e = move.entry as { item: Record<string, unknown>; refs?: Record<string, string | string[]> };
  return signedEntry({ sk, item: e.item, refs: e.refs as never, created_at: T0 + s, lens: move.lens });
}

function fold(mintEntries: ReturnType<typeof signed>[], claimEntries: ReturnType<typeof signed>[]) {
  const mints = foldMints({ entries: mintEntries, actors: acmeActors() });
  const claims = foldClaims({ entries: claimEntries, actors: acmeActors(), partyOf, rights: voucherRights(mints) });
  return { mints, claims };
}

describe('declaring a voucher', () => {
  it('normalizes the code and validates the face value and expiry', () => {
    expect(MEAL).toMatchObject({ id: 'MEAL', unit: 'MEAL', name: 'Lunch voucher', issuer: 'acme', faceValue: 8, currency: 'eur' });
    expect(() => buildVoucherDef({ unit: '1X', issuer: 'acme' })).toThrow(VoucherError);
    expect(() => buildVoucherDef({ unit: 'GIFT', issuer: 'acme', faceValue: 10 })).toThrow(/currency/);
    expect(() => buildVoucherDef({ unit: 'GIFT', issuer: 'acme', expiresOn: 'next year' })).toThrow(/date/);
    expect(normalizeVoucherDef({ unit: 'gift' }, 'acme')).toMatchObject({ unit: 'GIFT', name: 'GIFT', issuer: 'acme' });
    expect(normalizeVoucherDef({ unit: '!' }, 'acme')).toBeNull();
  });

  it('expires after its last day', () => {
    const d = buildVoucherDef({ unit: 'XMAS', issuer: 'acme', expiresOn: '2026-12-31' });
    expect(isVoucherExpired(d, new Date(2026, 11, 31, 23).getTime())).toBe(false);
    expect(isVoucherExpired(d, new Date(2027, 0, 1, 1).getTime())).toBe(true);
    expect(() => issueVoucher(d, { to: 'ada', amount: 1, now: new Date(2027, 0, 2).getTime() })).toThrow(/expired/);
  });
});

describe('issue, give, redeem', () => {
  it('lands every move in the issuer\'s logs and reads balances with the Flows access rule', () => {
    const issue = issueVoucher(MEAL, { to: 'ada', amount: 20, now: at(0) });
    expect(issue).toMatchObject({ holonId: 'acme', lens: 'flow_mints' });
    const give = giveVoucher(MEAL, { from: 'ada', to: 'bob', amount: 5, now: at(1) });
    expect(give).toMatchObject({ holonId: 'acme', lens: 'flow_claims' });
    const redeem = redeemVoucher(MEAL, { holder: 'bob', amount: 2, memo: 'canteen', now: at(2) });

    const { mints, claims } = fold(
      [signed(tre.sk, issue, 0)],
      [signed(ada.sk, give, 1), signed(bob.sk, redeem, 2)],
    );
    expect(claims.claims[0]).toMatchObject({ party: 'bob', status: 'approved', memo: `${REDEEM_MEMO}: canteen` });

    const [pos] = buildVoucherBook({ defs: [MEAL], mints, claims, now: at(3) });
    expect(pos).toMatchObject({ issued: 20, redeemed: 2, outstanding: 18, expired: false });
    expect(pos.holders.map((h) => [h.party, h.balance])).toEqual([['ada', 15], ['bob', 3]]);
    expect(pos.moves.map((m) => m.kind)).toEqual(['redeem', 'give', 'issue']);
    expect(holdingsOf([pos], 'bob')).toEqual([{ def: MEAL, balance: 3, expired: false }]);
    expect(balanceOf([pos], 'acme', 'meal', 'ada')).toBe(15);
  });

  it('a give past the balance is held as over and never counts; a member cannot issue', () => {
    const { mints, claims } = fold(
      [signed(tre.sk, issueVoucher(MEAL, { to: 'ada', amount: 3, now: at(0) }), 0), signed(ada.sk, issueVoucher(MEAL, { to: 'ada', amount: 99, now: at(0) }), 1)],
      [signed(ada.sk, giveVoucher(MEAL, { from: 'ada', to: 'bob', amount: 10, now: at(2) }), 2)],
    );
    expect(mints.mints.map((m) => m.status)).toEqual(['issued', 'rejected']);
    expect(claims.transfers[0].status).toBe('over');
    const [pos] = buildVoucherBook({ defs: [MEAL], mints, claims });
    expect(pos.holders.map((h) => [h.party, h.balance])).toEqual([['ada', 3]]);
  });

  it('refuses a give to oneself or past a known balance before anything is signed', () => {
    expect(() => giveVoucher(MEAL, { from: 'ada', to: 'ada', amount: 1 })).toThrow(/someone else/);
    expect(() => giveVoucher(MEAL, { from: 'ada', to: 'bob', amount: 4, balance: 3 })).toThrow(VoucherError);
    expect(() => redeemVoucher(MEAL, { holder: 'ada', amount: 0 })).toThrow(/positive/);
  });

  it('a disputed redemption does not burn the voucher', () => {
    const redeem = signed(ada.sk, redeemVoucher(MEAL, { holder: 'ada', amount: 4, now: at(1) }), 1);
    const verdict = buildClaimVerdict(redeem.id, 'dispute');
    const no = signedEntry({ sk: tre.sk, item: verdict.item as never, refs: verdict.refs as never, created_at: T0 + 2, lens: 'flow_claims' });
    const { mints, claims } = fold([signed(tre.sk, issueVoucher(MEAL, { to: 'ada', amount: 10, now: at(0) }), 0)], [redeem, no]);
    const [pos] = buildVoucherBook({ defs: [MEAL], mints, claims });
    expect(pos.holders[0]).toMatchObject({ party: 'ada', redeemed: 0, pending: 4, balance: 6 });
  });
});

describe('swaps', () => {
  // Acme issues MEAL, Beta issues FUEL. Beta's ambassador signs Beta's logs.
  const betaKey = testKey();
  const betaAmb = testKey();
  const betaActors = () => bootstrapActors({ members: [], ambassadors: [betaAmb.pk, betaKey.pk], genesis: betaKey.pk });
  const FUEL = buildVoucherDef({ unit: 'fuel', issuer: 'beta' });

  it('org to org: each issuer mints its own voucher to the other; state is read off both logs', () => {
    const swap = buildSwap({ id: 's1', maker: 'acme', give: { issuer: 'acme', unit: 'MEAL', amount: 10 }, want: { issuer: 'beta', unit: 'FUEL', amount: 8 }, now: at(0) });
    const empty = { mints: null, claims: null };
    expect(swapState(swap, () => empty).status).toBe('open');

    // Beta takes: a directed mint of FUEL to acme, tagged with the swap.
    const takerMove = swapLeg(swap, { side: 'taker', party: 'beta', def: FUEL, now: at(1) });
    expect(takerMove).toMatchObject({ holonId: 'beta', lens: 'flow_mints' });
    const betaMints = foldMints({ entries: [signed(betaAmb.sk, takerMove, 1)], actors: betaActors() });
    const logs = (acme: ReturnType<typeof foldMints> | null) => (issuer: string) =>
      issuer === 'beta' ? { mints: betaMints } : { mints: acme };
    const taken = swapState(swap, logs(null));
    expect(taken).toMatchObject({ status: 'taken', taker: 'beta' });

    // Acme completes: a directed mint of MEAL to beta.
    const makerMove = swapLeg(swap, { side: 'maker', party: 'acme', counterparty: 'beta', def: MEAL, now: at(2) });
    const acmeMints = foldMints({ entries: [signed(tre.sk, makerMove, 2)], actors: acmeActors() });
    expect(swapState(swap, logs(acmeMints))).toMatchObject({ status: 'settled', taker: 'beta' });
    expect(acmeMints.granted).toEqual({ beta: { MEAL: 10 } });
  });

  it('person to person: gives from balances; the first taker wins and later ones are listed', () => {
    const swap = buildSwap({ id: 's2', maker: 'ada', give: { issuer: 'acme', unit: 'MEAL', amount: 2 }, want: { issuer: 'acme', unit: 'GIFT', amount: 1 } });
    const GIFT = buildVoucherDef({ unit: 'gift', issuer: 'acme' });
    const mintE = [
      signed(tre.sk, issueVoucher(MEAL, { to: 'ada', amount: 5, now: at(0) }), 0),
      signed(tre.sk, issueVoucher(GIFT, { to: 'bob', amount: 1, now: at(0) }), 1),
      signed(tre.sk, issueVoucher(GIFT, { to: 'tre', amount: 1, now: at(0) }), 2),
    ];
    const bobTakes = signed(bob.sk, swapLeg(swap, { side: 'taker', party: 'bob', def: GIFT, balance: 1 }), 3);
    const treTakes = signed(tre.sk, swapLeg(swap, { side: 'taker', party: 'tre', def: GIFT }), 4);
    let f = fold(mintE, [bobTakes, treTakes]);
    expect(swapState(swap, () => f)).toMatchObject({ status: 'taken', taker: 'bob', extraTakers: ['tre'] });

    const adaCompletes = signed(ada.sk, swapLeg(swap, { side: 'maker', party: 'ada', counterparty: 'bob', def: MEAL, balance: 5 }), 5);
    f = fold(mintE, [bobTakes, treTakes, adaCompletes]);
    expect(swapState(swap, () => f).status).toBe('settled');
    const book = buildVoucherBook({ defs: [MEAL, GIFT], mints: f.mints, claims: f.claims });
    expect(balanceOf(book, 'acme', 'MEAL', 'bob')).toBe(2);
    expect(balanceOf(book, 'acme', 'GIFT', 'ada')).toBe(2);
  });

  it('refuses nonsense swaps and the wrong leg', () => {
    expect(() => buildSwap({ maker: 'ada', give: { issuer: 'acme', unit: 'MEAL', amount: 1 }, want: { issuer: 'acme', unit: 'meal', amount: 2 } })).toThrow(/different/);
    expect(() => buildSwap({ maker: 'ada', give: { issuer: 'acme', unit: 'MEAL', amount: 0 }, want: { issuer: 'beta', unit: 'FUEL', amount: 2 } })).toThrow(/positive/);
    const swap = buildSwap({ maker: 'ada', give: { issuer: 'acme', unit: 'MEAL', amount: 1 }, want: { issuer: 'beta', unit: 'FUEL', amount: 1 } });
    expect(() => swapLeg(swap, { side: 'taker', party: 'bob', def: MEAL })).toThrow(/not the voucher/);
    expect(() => swapLeg(swap, { side: 'taker', party: 'ada', def: FUEL })).toThrow(/own swap/);
    expect(() => swapLeg(swap, { side: 'maker', party: 'bob', counterparty: 'x', def: MEAL })).toThrow(/maker/);
    expect(swapState({ ...swap, cancelled: true }, () => null).status).toBe('cancelled');
  });
});

describe('voucherPartyOf', () => {
  const ledgerWith = (parties: Record<string, string>, seated: string[]) =>
    ({
      issuer: 'acme',
      defs: [],
      mints: null,
      book: [],
      claims: {
        parties: { partyOf: (pk: string) => parties[pk] ?? null, keysOf: () => [] },
        actors: { isAcceptedAt: (pk: string) => seated.includes(pk) },
      },
    }) as never;

  it('an attested identity first, else a seated key acts for itself, else nobody', () => {
    const ledger = ledgerWith({ aa: '235114395' }, ['bb']);
    expect(voucherPartyOf(ledger, 'AA')).toBe('235114395');
    expect(voucherPartyOf(ledger, 'bb')).toBe('bb');
    expect(voucherPartyOf(ledger, 'cc')).toBeNull();
    expect(voucherPartyOf(ledger, null)).toBeNull();
    expect(voucherPartyOf({ issuer: 'x', defs: [], mints: null, claims: null, book: [] }, 'aa')).toBeNull();
  });
});
