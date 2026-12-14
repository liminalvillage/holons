// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { createNeed } from '../needs/transform.js';
import { createOffer } from '../offers/transform.js';
import type { Quest } from '../tasks/types.js';
import { openThread, reply } from './compose.js';
import { negotiationContact, subjectOfRecord } from './contact.js';
import { settleAgreement, type SettlePorts } from './runner.js';
import { agreementIds } from './settle.js';
import { foldThread } from './thread.js';
import type { Agreement, NegotiationSubject } from './types.js';

const pk = () => getPublicKey(generateSecretKey());

function agreed(subject: NegotiationSubject, owner: { pk: string; holon: string }, other: { pk: string; holon: string }): Agreement {
  const m1 = openThread({ subject, me: other.pk, myHolon: other.holon, to: owner.pk, type: 'propose', terms: { quantity: 2, unit: 'kg' }, now: 1 });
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

  it('subject a need: the asker claims it once; the giver has nothing to do', async () => {
    const need = createNeed({ holonId: 'holon-a', initiator: { id: 'a' }, title: 'flour', demand: { quantity: 2, unit: 'kg' }, id: 'need-1', now: 1 });
    const a = agreed({ kind: 'need', holon: 'holon-a', id: 'need-1' }, asker, giver);
    const ports = memory([['holon-a', need]]);
    const ctx = { me: asker.pk, myHolon: 'holon-a', initiator: { id: 'a' }, now: 10 };

    expect(await settleAgreement(a, ports, ctx)).toMatchObject({ step: 'claim-need', done: true, wrote: { holon: 'holon-a', id: 'need-1' } });
    expect(ports.store.get('holon-a/need-1')!.status).toBe('claimed');
    expect(await settleAgreement(a, ports, ctx)).toMatchObject({ done: true, reason: 'already settled' });
    expect(ports.writes).toBe(1);

    expect(await settleAgreement(a, ports, { ...ctx, me: giver.pk, myHolon: 'holon-b' })).toEqual({ step: 'none', done: true });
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
