// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Settling an agreement against a store: read the record, take this side's
// step (settle.ts), write the result. Ports keep it free of any one host; a
// runner calls it after every fold until it reports `done`, so a record that
// was not readable yet (a partner's offer still on its way) settles on a
// later pass. Each side writes only its own holon.

import type { PublishedNeed } from '../needs/types.js';
import type { OfferRecord } from '../offers/types.js';
import type { Quest, QuestInitiator } from '../tasks/types.js';
import { agreementIds, needForAgreedOffer, reserveForAgreement, settleNeed, settlementStep, type SettlementStep } from './settle.js';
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
  /** Who I am on a need I create (for an agreed offer). */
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

  // reserve-offer
  if (a.subject.holon !== ctx.myHolon) return { step, done: true, reason: 'the offer is not in your holon' };
  const offer = (await ports.get(a.subject.holon, a.subject.id)) as OfferRecord | null;
  if (!offer) return { step, done: false, reason: 'offer not found' };
  const r = reserveForAgreement(offer, a, now);
  if (!r.ok) return { step, done: true, reason: r.reason === 'duplicate' ? 'already settled' : r.reason };
  await ports.write(ctx.myHolon, r.offer);
  return { step, done: true, wrote: { holon: ctx.myHolon, id: a.subject.id } };
}
