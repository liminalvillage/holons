// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { bytesToHex } from '@noble/hashes/utils';
import { createNeed } from '../needs/transform.js';
import { createOffer } from '../offers/transform.js';
import { openThread, reply } from './compose.js';
import { agreementIds, formatTerms, needForAgreedOffer, reserveForAgreement, settleNeed, settlementStep } from './settle.js';
import { foldThread } from './thread.js';
import { unwrapNegotiation, wrapNegotiation } from './wire.js';
import type { Agreement, NegotiationSubject } from './types.js';

const key = () => {
  const sk = generateSecretKey();
  return { sk: bytesToHex(sk), pk: getPublicKey(sk) };
};

function agree(subject: NegotiationSubject, owner: { pk: string; holon: string }, other: { pk: string; holon: string }): Agreement {
  const m1 = openThread({ subject, me: other.pk, myHolon: other.holon, to: owner.pk, type: 'propose', terms: { quantity: 2, unit: 'kg', when: 'Friday', price: 5, currency: 'EUR' }, now: 1 });
  const t1 = foldThread([{ sender: other.pk, message: m1 }])!;
  const m2 = reply(t1, { me: owner.pk, myHolon: owner.holon, type: 'agree', now: 2 });
  return foldThread([
    { sender: other.pk, message: m1 },
    { sender: owner.pk, message: m2 },
  ])!.agreement!;
}

describe('wire', () => {
  it('round-trips through NIP-17: the recipient and the sender both read it, sender from the seal', () => {
    const a = key();
    const b = key();
    const m = openThread({ subject: { kind: 'need', holon: 'ha', id: 'n1' }, me: b.pk, myHolon: 'hb', to: a.pk, type: 'inquire', note: 'still need it?' });
    const [toA, toSelf] = wrapNegotiation(b.sk, m);
    expect(unwrapNegotiation(toA, a.sk)).toEqual({ sender: b.pk, message: m });
    expect(unwrapNegotiation(toSelf, b.sk)).toEqual({ sender: b.pk, message: m });
    expect(unwrapNegotiation(toA, key().sk)).toBeNull();
  });

  it('refuses an oversized message', () => {
    const b = key();
    const m = openThread({ subject: { kind: 'need', holon: 'ha', id: 'n1' }, me: b.pk, myHolon: 'hb', to: key().pk, type: 'inquire', note: 'x'.repeat(1000) });
    expect(() => wrapNegotiation(b.sk, { ...m, note: 'x'.repeat(9000) })).toThrow(/too large/);
  });
});

describe('settlement', () => {
  const asker = { pk: key().pk, holon: 'holon-a' };
  const giver = { pk: key().pk, holon: 'holon-b' };

  it('subject a need: the requester answers and claims, naming the offer the provider reserves', () => {
    const need = createNeed({ holonId: 'holon-a', initiator: { id: 'holon-a' }, title: 'flour', demand: { quantity: 2, unit: 'kg' }, id: 'need-1', now: 1 });
    const a = agree({ kind: 'need', holon: 'holon-a', id: 'need-1' }, asker, giver);
    expect(a.requester).toEqual({ pubkey: asker.pk, holon: 'holon-a' });
    expect(settlementStep(a, asker.pk)).toBe('claim-need');
    expect(settlementStep(a, giver.pk)).toBe('reserve-offer');
    expect(settlementStep(a, key().pk)).toBe('none');

    const r = settleNeed(need, a, 10);
    expect(r.ok).toBe(true);
    expect(r.record.status).toBe('claimed');
    const resp = r.record.responses!.find((x) => x.id === agreementIds(a).responseId)!;
    expect(resp).toMatchObject({ responder: { id: 'holon-b', holonId: 'holon-b' }, price: 5, currency: 'EUR', message: '2 kg · Friday · 5 EUR', offerId: agreementIds(a).offerId, offerHolonId: 'holon-b', reservationId: agreementIds(a).reservationId });
    expect(settleNeed(r.record, a, 11)).toMatchObject({ ok: true, reason: 'already settled' });
  });

  it('subject an offer: requester need and provider reservation name each other', () => {
    const offer = createOffer({ holonId: 'holon-b', initiator: { id: 'holon-b' }, title: 'flour', supply: { quantity: 10, unit: 'kg' }, id: 'offer-1', now: 1 });
    const a = agree({ kind: 'offer', holon: 'holon-b', id: 'offer-1' }, giver, asker);
    expect(a.provider.holon).toBe('holon-b');
    expect(settlementStep(a, asker.pk)).toBe('request-offer');
    expect(settlementStep(a, giver.pk)).toBe('reserve-offer');

    const ids = agreementIds(a);
    const req = needForAgreedOffer(offer, a, { id: 'holon-a' }, 10);
    expect(req.ok).toBe(true);
    expect(req.record).toMatchObject({ id: ids.needId, status: 'claimed', wants: { offerId: 'offer-1', holonId: 'holon-b' } });
    expect(req.record!.responses![0]).toMatchObject({ id: ids.responseId, offerId: 'offer-1', reservationId: ids.reservationId });

    const res = reserveForAgreement(offer, a, 10);
    expect(res.ok).toBe(true);
    expect(res.reservation).toMatchObject({ id: ids.reservationId, needId: ids.needId, needHolonId: 'holon-a', responseId: ids.responseId, quantity: 2 });
  });

  it('subject an offer: the requester still settles after the provider reserved all of it for them', () => {
    const offer = createOffer({ holonId: 'holon-b', initiator: { id: 'holon-b' }, title: 'drill', supply: { quantity: 2, unit: 'kg' }, id: 'offer-1', now: 1 });
    const a = agree({ kind: 'offer', holon: 'holon-b', id: 'offer-1' }, giver, asker);
    const reserved = reserveForAgreement(offer, a, 10);
    expect(reserved.ok).toBe(true);
    expect(needForAgreedOffer(reserved.offer, a, { id: 'holon-a' }, 11).ok).toBe(true);
    // Someone else's reservation still counts.
    const taken = { ...reserved.offer, reservations: reserved.offer.reservations.map((r) => ({ ...r, id: 'resv-other' })) };
    expect(needForAgreedOffer(taken, a, { id: 'holon-a' }, 11)).toMatchObject({ ok: false, reason: /insufficient/ });
  });

  it('refuses to settle a different record', () => {
    const a = agree({ kind: 'need', holon: 'holon-a', id: 'need-1' }, asker, giver);
    const other = createNeed({ holonId: 'holon-a', initiator: { id: 'holon-a' }, title: 'x', id: 'need-2' });
    expect(settleNeed(other, a).ok).toBe(false);
  });

  it('formats terms in a line', () => {
    expect(formatTerms({ quantity: 1, where: 'the market', returnBy: '2027-01-10' })).toBe('1 · at the market · back by 2027-01-10');
  });
});
