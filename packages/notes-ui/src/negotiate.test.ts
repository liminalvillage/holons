// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { pubkeyOfSecret } from '@holons/core/auth';
import { agreementIds, openThread, wrapNegotiation, type Drafter } from '@holons/core/negotiation';
import type { NostrEventLike } from '@holons/core/nostr';
import { createNeed } from '@holons/core/needs';
import { createOffer, remainingSupply, type OfferRecord } from '@holons/core/offers';
import type { Quest } from '@holons/core/tasks';
import { createNegotiator, type NegotiatorPorts } from './negotiate.js';
import { freshState } from './state.js';

/** One relay and one store both agents see, as two daemons on shared relays would. */
function world() {
  const relay: NostrEventLike[] = [];
  const listeners: Array<{ pubkey: string; on: (w: NostrEventLike) => void }> = [];
  const store = new Map<string, Quest>();
  const writes: Array<[string, Quest]> = [];
  const ports = (): NegotiatorPorts => ({
    get: async (holon, id) => store.get(`${holon}/${id}`) ?? null,
    write: async (holon, record) => {
      writes.push([holon, record]);
      store.set(`${holon}/${record.id}`, record);
      return true;
    },
    publish: (events) => {
      for (const e of events) {
        relay.push(e);
        const p = e.tags.find((t) => t[0] === 'p')?.[1];
        for (const l of listeners) if (l.pubkey === p) l.on(e);
      }
    },
    listen: (pubkey, _since, on) => {
      const l = { pubkey, on };
      listeners.push(l);
      for (const e of relay) if (e.tags.some((t) => t[0] === 'p' && t[1] === pubkey)) on(e);
      return () => listeners.splice(listeners.indexOf(l), 1);
    },
  });
  return { relay, store, writes, ports };
}

function agent(w: ReturnType<typeof world>, holon: string, drafter?: Drafter) {
  const secret = randomBytes(32).toString('hex');
  const state = freshState();
  const n = createNegotiator({ secret, myHolon: holon, initiator: { id: holon }, state, save: async () => {}, ports: w.ports(), drafter });
  return { n, state, secret, pk: pubkeyOfSecret(secret) };
}

const settled = () => new Promise((r) => setTimeout(r, 20));

describe('createNegotiator', () => {
  it('two agents agree on an offer and each settles into its own holon', async () => {
    const w = world();
    const alice = agent(w, 'holon-a');
    const bob = agent(w, 'holon-b');
    w.store.set('holon-a/offer-1', { ...createOffer({ holonId: 'holon-a', initiator: { id: 'a' }, title: 'drill', supply: { quantity: 1, unit: 'one' }, mode: 'lend', id: 'offer-1', now: 1 }), negotiate: alice.pk });
    alice.n.start();
    bob.n.start();

    await bob.n.open('holon-a', 'offer-1', { type: 'propose', terms: { quantity: 1, when: 'Saturday', returnBy: '2026-12-20' }, note: 'for the shelves' });
    await settled();
    const [seen] = alice.n.threads();
    expect(seen).toMatchObject({ other: bob.pk, turn: 'me', status: 'open', subject: { kind: 'offer', id: 'offer-1', title: 'drill' } });
    expect(seen.moves).toContain('agree');

    await alice.n.send(seen.thread, { type: 'agree', note: 'see you Saturday' });
    await settled();
    expect(alice.n.threads()[0].status).toBe('agreed');
    expect(bob.n.threads()[0].status).toBe('agreed');

    const a = alice.n.threads()[0].agreement!;
    const ids = agreementIds(a);
    expect(w.store.get('holon-a/offer-1')!.reservations[0]).toMatchObject({ id: ids.reservationId, needHolonId: 'holon-b' });
    expect(w.store.get(`holon-b/${ids.needId}`)).toMatchObject({ status: 'claimed', claimedResponseId: ids.responseId });
    expect(alice.n.threads()[0].settlement).toMatchObject({ done: true, wrote: { holon: 'holon-a' } });
    expect(bob.n.threads()[0].settlement).toMatchObject({ done: true, wrote: { holon: 'holon-b' } });
    expect(w.writes.every(([holon, r]) => (holon === 'holon-a') === (r.id === 'offer-1'))).toBe(true);

    // Each settled once, however often it settles again.
    await alice.n.settle();
    await bob.n.settle();
    expect(w.writes).toHaveLength(2);
  });

  it('refuses a record that names no agent, and its own', async () => {
    const w = world();
    const alice = agent(w, 'holon-a');
    w.store.set('holon-a/o', createOffer({ holonId: 'holon-a', initiator: { id: 'a' }, title: 'x', supply: { quantity: 1, unit: 'one' }, id: 'o', now: 1 }));
    await expect(alice.n.open('holon-a', 'o', { type: 'inquire' })).rejects.toThrow(/no agent/);
    w.store.set('holon-a/o', { ...w.store.get('holon-a/o')!, negotiate: alice.pk });
    await expect(alice.n.open('holon-a', 'o', { type: 'inquire' })).rejects.toThrow(/yours/);
    await expect(alice.n.open('holon-a', 'missing', { type: 'inquire' })).rejects.toThrow(/No such record/);
  });

  it('answering a need sets the amount aside from the offer it is given from, and never promises more than is left', async () => {
    const w = world();
    const alice = agent(w, 'holon-a');
    const bob = agent(w, 'holon-b');
    const need = (id: string, quantity: number) => w.store.set(`holon-a/${id}`, { ...createNeed({ holonId: 'holon-a', initiator: { id: 'a' }, title: 'oil', category: 'food', demand: { quantity, unit: 'l' }, id, now: 1 }), negotiate: alice.pk });
    need('n1', 15);
    need('n2', 50);
    w.store.set('holon-b/oil', createOffer({ holonId: 'holon-b', initiator: { id: 'b' }, title: 'Olive oil', supply: { quantity: 60, unit: 'l' }, id: 'oil', now: 1 }));
    alice.n.start();
    bob.n.start();

    await bob.n.open('holon-a', 'n1', { type: 'propose', terms: { quantity: 10 }, offer: 'oil' });
    await settled();
    const t = alice.n.threads()[0];
    // A counter and an agreement from the giver keep the offer named at the start.
    await alice.n.send(t.thread, { type: 'propose', terms: { quantity: 15, unit: 'l' } });
    await settled();
    await bob.n.send(t.thread, { type: 'agree' });
    await settled();
    const left = () => remainingSupply(w.store.get('holon-b/oil') as OfferRecord);
    expect(left()).toBe(45);
    expect(w.store.get('holon-a/n1')).toMatchObject({ status: 'claimed', responses: [{ offerId: 'oil', offerHolonId: 'holon-b' }] });

    await expect(bob.n.open('holon-a', 'n2', { type: 'propose', terms: { quantity: 50 }, offer: 'oil' })).rejects.toThrow(/only 45 l left/);
    await expect(bob.n.open('holon-a', 'n2', { type: 'propose', terms: { quantity: 5, unit: 'kg' }, offer: 'oil' })).rejects.toThrow(/counted in l/);
    await expect(bob.n.open('holon-a', 'n2', { type: 'propose', terms: { quantity: 5 }, offer: 'gone' })).rejects.toThrow(/not open any more/);
    await bob.n.open('holon-a', 'n2', { type: 'propose', terms: { quantity: 40 }, offer: 'oil' });
    await settled();
    const t2 = alice.n.threads().find((x) => x.subject.id === 'n2')!;
    await alice.n.send(t2.thread, { type: 'propose', terms: { quantity: 46, unit: 'l' } });
    await settled();
    await expect(bob.n.send(t2.thread, { type: 'agree' })).rejects.toThrow(/only 45 l left/);
    expect(left()).toBe(45);
  });

  it("an amount without a unit takes the record's", async () => {
    const w = world();
    const alice = agent(w, 'holon-a');
    const bob = agent(w, 'holon-b');
    w.store.set('holon-a/f', { ...createOffer({ holonId: 'holon-a', initiator: { id: 'a' }, title: 'flour', supply: { quantity: 5, unit: 'kg' }, id: 'f', now: 1 }), negotiate: alice.pk });
    expect((await bob.n.open('holon-a', 'f', { type: 'propose', terms: { quantity: 2 } })).terms).toEqual({ quantity: 2, unit: 'kg' });
    // A counter-proposal's too, not only the opening one's.
    alice.n.start();
    await settled();
    expect((await alice.n.send(alice.n.threads()[0].thread, { type: 'propose', terms: { quantity: 1 } })).terms).toEqual({ quantity: 1, unit: 'kg' });
  });

  it('keeps only messages about my records or threads I opened, once each', async () => {
    const w = world();
    const alice = agent(w, 'holon-a');
    const mallory = randomBytes(32).toString('hex');
    const mpk = pubkeyOfSecret(mallory);
    const about = (holon: string) => openThread({ subject: { kind: 'need', holon, id: 'n' }, me: mpk, myHolon: 'holon-m', to: alice.pk, type: 'inquire', now: 1 });

    const [elsewhere] = wrapNegotiation(mallory, about('holon-z'));
    expect(await alice.n.receive(elsewhere)).toBe(false);
    const [mine] = wrapNegotiation(mallory, about('holon-a'));
    expect(await alice.n.receive(mine)).toBe(true);
    expect(await alice.n.receive(mine)).toBe(false);
    expect(alice.n.threads()).toHaveLength(1);
    expect(alice.state.negotiation.since).toBeGreaterThan(0);
  });

  it('a drafter only suggests: the draft waits and goes stale when the thread moves on', async () => {
    const w = world();
    const drafter: Drafter = { draft: async () => ({ type: 'decline', why: 'test' }) };
    const alice = agent(w, 'holon-a', drafter);
    const bob = agent(w, 'holon-b');
    w.store.set('holon-a/o', { ...createOffer({ holonId: 'holon-a', initiator: { id: 'a' }, title: 'x', supply: { quantity: 1, unit: 'one' }, id: 'o', now: 1 }), negotiate: alice.pk });
    alice.n.start();
    bob.n.start();
    await bob.n.open('holon-a', 'o', { type: 'inquire', note: 'still there?' });
    await settled();
    const t = alice.n.threads()[0];
    expect(t.draft).toMatchObject({ type: 'decline' });
    expect(w.relay).toHaveLength(2); // only Bob's message and his own copy: nothing sent for Alice

    await alice.n.send(t.thread, { type: 'inquire', note: 'yes' });
    expect(alice.n.threads()[0].draft).toBeUndefined();
  });
});
