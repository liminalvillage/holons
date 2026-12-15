// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { createNeed } from '../needs/transform.js';
import type { PublishedNeed } from '../needs/types.js';
import { createOffer, remainingSupply } from '../offers/transform.js';
import type { OfferRecord } from '../offers/types.js';
import type { Quest } from '../tasks/types.js';
import { openThread, reply } from './compose.js';
import { negotiationContact, subjectOfRecord } from './contact.js';
import { settleAgreement, type SettlePorts } from './runner.js';
import { agreementIds } from './settle.js';
import { foldThread } from './thread.js';
import type { Agreement, NegotiationSubject, Terms } from './types.js';

const pk = () => getPublicKey(generateSecretKey());

function agreed(subject: NegotiationSubject, owner: { pk: string; holon: string }, other: { pk: string; holon: string }, offer?: string, terms: Terms = { quantity: 2, unit: 'kg' }): Agreement {
  const m1 = openThread({ subject, me: other.pk, myHolon: other.holon, to: owner.pk, type: 'propose', terms, offer, now: 1 });
  const t1 = foldThread([{ sender: other.pk, message: m1 }])!;
  const m2 = reply(t1, { me: owner.pk, myHolon: owner.holon, type: 'agree', now: 2 });
  return foldThread([
    { sender: other.pk, message: m1 },
    { sender: owner.pk, message: m2 },
  ])!.agreement!;
}

function memory(seed: Array<[string, Quest]> = []): SettlePorts & { store: Map<string, Quest>; writes: number } {
  const store = new Map(seed.map(([holon, r]) => [`${holon}/${r.id}`, r]));
  const ports = {
    store,
    writes: 0,
    get: async (holon: string, id: string) => store.get(`${holon}/${id}`) ?? null,
    write: async (holon: string, record: Quest) => {
      ports.writes++;
      store.set(`${holon}/${record.id}`, record);
      return true;
    },
  };
  return ports;
}

describe('contact', () => {
  it('reads the agent key a record names, and nothing else', () => {
    const key = pk();
    expect(negotiationContact({ negotiate: key.toUpperCase() })).toBe(key);
    expect(negotiationContact({ negotiate: 'npub1abc' })).toBeNull();
    expect(negotiationContact({})).toBeNull();
    expect(negotiationContact(null)).toBeNull();
  });

  it('makes a subject only of a need or an offer', () => {
    expect(subjectOfRecord({ type: 'need', id: 'n1', title: 'flour' }, 'h')).toEqual({ kind: 'need', holon: 'h', id: 'n1', title: 'flour' });
    expect(subjectOfRecord({ type: 'task', id: 't1' }, 'h')).toBeNull();
  });
});

describe('settleAgreement', () => {
  const asker = { pk: pk(), holon: 'holon-a' };
  const giver = { pk: pk(), holon: 'holon-b' };

  it('subject a need: the asker claims it once', async () => {
    const need = createNeed({ holonId: 'holon-a', initiator: { id: 'a' }, title: 'flour', demand: { quantity: 2, unit: 'kg' }, id: 'need-1', now: 1 });
    const a = agreed({ kind: 'need', holon: 'holon-a', id: 'need-1' }, asker, giver);
    const ports = memory([['holon-a', need]]);
    const ctx = { me: asker.pk, myHolon: 'holon-a', initiator: { id: 'a' }, now: 10 };

    expect(await settleAgreement(a, ports, ctx)).toMatchObject({ step: 'claim-need', done: true, wrote: { holon: 'holon-a', id: 'need-1' } });
    expect(ports.store.get('holon-a/need-1')!.status).toBe('claimed');
    expect(await settleAgreement(a, ports, ctx)).toMatchObject({ done: true, reason: 'already settled' });
    expect(ports.writes).toBe(1);
  });

  describe('subject a need: the giver reserves', () => {
    const subject = { kind: 'need', holon: 'holon-a', id: 'need-1' } as const;
    const need = createNeed({ holonId: 'holon-a', initiator: { id: 'a' }, title: 'flour', category: 'food', demand: { quantity: 2, unit: 'kg' }, id: 'need-1', now: 1 });
    const standing = (quantity: number, unit = 'kg') => createOffer({ holonId: 'holon-b', initiator: { id: 'b' }, title: 'stone-ground flour', category: 'food', supply: { quantity, unit }, id: 'offer-1', now: 1 });
    const asks = { me: asker.pk, myHolon: 'holon-a', initiator: { id: 'a' }, now: 10 };
    const gives = { me: giver.pk, myHolon: 'holon-b', initiator: { id: 'b' }, now: 11 };
    const offerOf = (p: ReturnType<typeof memory>, id: string) => p.store.get(`holon-b/${id}`) as OfferRecord;

    it('the standing offer named in the thread, once, in either order, and both records name each other', async () => {
      const a = agreed(subject, asker, giver, 'offer-1');
      const ids = agreementIds(a);
      for (const order of [[asks, gives], [gives, asks]]) {
        const ports = memory([['holon-a', need], ['holon-b', standing(5)]]);
        for (const ctx of [...order, ...order]) expect((await settleAgreement(a, ports, ctx)).done).toBe(true);
        expect(ports.writes).toBe(2);
        const offer = offerOf(ports, 'offer-1');
        expect(remainingSupply(offer)).toBe(3);
        expect(offer.reservations).toMatchObject([{ id: ids.reservationId, needId: 'need-1', needHolonId: 'holon-a', responseId: ids.responseId, quantity: 2 }]);
        const claimed = ports.store.get('holon-a/need-1') as PublishedNeed;
        expect(claimed.responses).toMatchObject([{ id: ids.responseId, offerId: 'offer-1', offerHolonId: 'holon-b', reservationId: ids.reservationId }]);
      }
    });

    it('an offer raised for this need when none was named, with nothing left for anyone else', async () => {
      const a = agreed(subject, asker, giver, undefined, { returnBy: '2027-01-10' });
      const ids = agreementIds(a);
      const ports = memory([['holon-a', need]]);
      expect(await settleAgreement(a, ports, gives)).toMatchObject({ step: 'reserve-offer', done: true, wrote: { holon: 'holon-b', id: ids.offerId } });
      const offer = offerOf(ports, ids.offerId);
      expect(offer).toMatchObject({ title: 'flour', mode: 'lend', supply: { quantity: 2, unit: 'kg' }, source: { kind: 'need', needId: 'need-1', holonId: 'holon-a' } });
      expect(remainingSupply(offer)).toBe(0);
      expect(await settleAgreement(a, ports, gives)).toMatchObject({ done: true, reason: 'already settled' });
      await settleAgreement(a, ports, asks);
      expect((ports.store.get('holon-a/need-1') as PublishedNeed).responses).toMatchObject([{ offerId: ids.offerId, reservationId: ids.reservationId }]);
      expect(ports.writes).toBe(2);
    });

    it('nothing, and says why, when the offer cannot cover it', async () => {
      const a = agreed(subject, asker, giver, 'offer-1');
      for (const [offer, why] of [[standing(1), /less left/], [standing(9, 'hour'), /another unit/], [{ ...standing(9), status: 'withdrawn' as const }, /no longer open/]] as const) {
        const ports = memory([['holon-a', need], ['holon-b', offer]]);
        expect(await settleAgreement(a, ports, gives)).toMatchObject({ done: true, reason: why });
        expect(ports.writes).toBe(0);
      }
      expect(await settleAgreement(a, memory([['holon-a', need]]), gives)).toMatchObject({ done: false, reason: /not found/ });
    });

    it('only the giver can name the offer: the asker cannot pick one for them', () => {
      const m1 = openThread({ subject, me: giver.pk, myHolon: 'holon-b', to: asker.pk, type: 'propose', terms: { quantity: 1 }, offer: 'offer-1', now: 1 });
      const t1 = foldThread([{ sender: giver.pk, message: m1 }])!;
      const m2 = reply(t1, { me: asker.pk, myHolon: 'holon-a', type: 'agree', offer: 'offer-9', now: 2 });
      expect(foldThread([{ sender: giver.pk, message: m1 }, { sender: asker.pk, message: m2 }])!.agreement!.offer).toBe('offer-1');
    });
  });

  it('subject an offer: the asker publishes the answered need, the giver reserves; both once', async () => {
    const offer = createOffer({ holonId: 'holon-b', initiator: { id: 'b' }, title: 'flour', supply: { quantity: 5, unit: 'kg' }, id: 'offer-1', now: 1 });
    const a = agreed({ kind: 'offer', holon: 'holon-b', id: 'offer-1' }, giver, asker);
    const ids = agreementIds(a);
    const ports = memory([['holon-b', offer]]);

    const asks = { me: asker.pk, myHolon: 'holon-a', initiator: { id: 'a' }, now: 10 };
    expect(await settleAgreement(a, ports, asks)).toMatchObject({ step: 'request-offer', done: true, wrote: { holon: 'holon-a', id: ids.needId } });
    expect(ports.store.get(`holon-a/${ids.needId}`)!.status).toBe('claimed');
    expect(await settleAgreement(a, ports, asks)).toMatchObject({ reason: 'already settled' });

    const gives = { me: giver.pk, myHolon: 'holon-b', initiator: { id: 'b' }, now: 11 };
    expect(await settleAgreement(a, ports, gives)).toMatchObject({ step: 'reserve-offer', done: true });
    expect(ports.store.get('holon-b/offer-1')!.reservations[0].id).toBe(ids.reservationId);
    expect(await settleAgreement(a, ports, gives)).toMatchObject({ done: true, reason: 'already settled' });
    expect(ports.writes).toBe(2);
  });

  it('waits for a record it cannot read yet, and refuses to settle in another holon', async () => {
    const a = agreed({ kind: 'offer', holon: 'holon-b', id: 'offer-1' }, giver, asker);
    const ports = memory();
    expect(await settleAgreement(a, ports, { me: asker.pk, myHolon: 'holon-a', initiator: { id: 'a' } })).toMatchObject({ done: false, reason: 'offer not found' });
    expect(await settleAgreement(a, ports, { me: asker.pk, myHolon: 'holon-x', initiator: { id: 'a' } })).toMatchObject({ done: true, reason: /not this one/ });
    expect(ports.writes).toBe(0);
  });
});
