// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Settling an agreement against a store: read the record, take this side's
// step (settle.ts), write the result. Ports keep it free of any one host; a
// runner calls it after every fold until it reports `done`, so a record that
// was not readable yet (a partner's offer still on its way) settles on a
// later pass. Each side writes only its own holon.

import type { PublishedNeed } from '../needs/types.js';
import { normalizeOffer } from '../offers/transform.js';
import type { OfferRecord } from '../offers/types.js';
import type { Quest, QuestInitiator } from '../tasks/types.js';
import { agreementIds, needForAgreedOffer, offerForAgreedNeed, reserveForAgreement, reserveForNeed, settleNeed, settlementStep, type SettlementStep } from './settle.js';
import type { Agreement } from './types.js';

export interface SettlePorts {
  /** A record on the `quests` lens of any holon; null when it is not there (yet). */
  get(holon: string, id: string): Promise<Quest | null>;
  /** Write a record to one of MY holons, publishing it as the host publishes needs and offers. */
  write(holon: string, record: Quest): Promise<boolean>;
}

export interface SettleContext {
  me: string;
  /** The holon I settle in: it must be the one my messages named. */
  myHolon: string;
  /** Who I am on a record the agreement creates: a need for an offer, an offer for a need. */
  initiator: QuestInitiator;
  now?: number;
}

export interface SettleOutcome {
  step: SettlementStep;
  /** Nothing left to do for this agreement on my side. */
  done: boolean;
  /** The record written this time. */
  wrote?: { holon: string; id: string };
  reason?: string;
}

export async function settleAgreement(a: Agreement, ports: SettlePorts, ctx: SettleContext): Promise<SettleOutcome> {
  const step = settlementStep(a, ctx.me);
  if (step === 'none') return { step, done: true };
  const mine = step === 'reserve-offer' ? a.provider : a.requester;
  if (mine.holon !== ctx.myHolon) return { step, done: true, reason: `agreed for holon ${mine.holon}, not this one` };
  const now = ctx.now ?? Date.now();
  const ids = agreementIds(a);

  if (step === 'claim-need') {
    if (a.subject.holon !== ctx.myHolon) return { step, done: true, reason: 'the need is not in your holon' };
    const need = (await ports.get(a.subject.holon, a.subject.id)) as PublishedNeed | null;
    if (!need) return { step, done: false, reason: 'need not found' };
    const r = settleNeed(need, a, now);
    if (!r.ok) return { step, done: true, reason: r.reason };
    if (r.reason === 'already settled') return { step, done: true, reason: r.reason };
    await ports.write(ctx.myHolon, r.record);
    return { step, done: true, wrote: { holon: ctx.myHolon, id: String(r.record.id) } };
  }

  if (step === 'request-offer') {
    if (await ports.get(ctx.myHolon, ids.needId)) return { step, done: true, reason: 'already settled' };
    const offer = (await ports.get(a.subject.holon, a.subject.id)) as OfferRecord | null;
    if (!offer) return { step, done: false, reason: 'offer not found' };
    const r = needForAgreedOffer(offer, a, ctx.initiator, now);
    if (!r.ok || !r.record) return { step, done: true, reason: r.reason };
    await ports.write(ctx.myHolon, r.record);
    return { step, done: true, wrote: { holon: ctx.myHolon, id: ids.needId } };
  }

  if (a.subject.kind === 'need') return giveForNeed(a, ports, ctx, now);

  // reserve-offer
  if (a.subject.holon !== ctx.myHolon) return { step, done: true, reason: 'the offer is not in your holon' };
  const offer = (await ports.get(a.subject.holon, a.subject.id)) as OfferRecord | null;
  if (!offer) return { step, done: false, reason: 'offer not found' };
  const r = reserveForAgreement(offer, a, now);
  if (!r.ok) return { step, done: true, reason: r.reason === 'duplicate' ? 'already settled' : r.reason };
  await ports.write(ctx.myHolon, r.offer);
  return { step, done: true, wrote: { holon: ctx.myHolon, id: a.subject.id } };
}

const NOT_RESERVED: Record<string, string> = {
  closed: 'your offer is no longer open, so nothing was reserved',
  insufficient: 'your offer has less left than you agreed to give, so nothing was reserved',
  unit: 'your offer is counted in another unit, so nothing was reserved',
  invalid_quantity: 'the agreed amount is not one your offer can reserve',
};

/** The provider's side of an agreement about a need: the offer it is given from holds the reservation. */
async function giveForNeed(a: Agreement, ports: SettlePorts, ctx: SettleContext, now: number): Promise<SettleOutcome> {
  const step = 'reserve-offer' as const;
  const offerId = a.offer ?? agreementIds(a).offerId;
  const standing = await ports.get(ctx.myHolon, offerId);
  if (!a.offer && standing) return { step, done: true, reason: 'already settled' };
  if (a.offer && !standing) return { step, done: false, reason: 'your offer was not found' };
  const need = (await ports.get(a.subject.holon, a.subject.id)) as PublishedNeed | null;
  if (!need) return { step, done: false, reason: 'need not found' };
  const offer = standing ? normalizeOffer(standing, now) : null;
  if (standing && !offer) return { step, done: true, reason: 'the record you give from is not an offer' };
  const r = offer ? reserveForNeed(offer, need, a, now) : offerForAgreedNeed(need, a, ctx.initiator, now);
  if (!r.ok) return { step, done: true, reason: r.reason === 'duplicate' ? 'already settled' : (NOT_RESERVED[r.reason ?? ''] ?? r.reason) };
  await ports.write(ctx.myHolon, r.offer);
  return { step, done: true, wrote: { holon: ctx.myHolon, id: offerId } };
}
