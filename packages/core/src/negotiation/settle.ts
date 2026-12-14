// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An agreement becomes the records every surface already reads: a need
// answered and claimed (with its handoff code), and — when the subject was an
// offer — the offer's reservation. Each side writes only its own holon, and
// every id derives from the agreement, so the two halves name each other
// without another message:
//
//   subject = need   requester (the need's owner) answers and claims it.
//                    The provider writes nothing.
//   subject = offer  requester publishes a need for the offer, answered and
//                    claimed; the provider reserves the offer for that need.
//
// Pure: the runner reads the record, calls the step for its side, and writes
// the result with its own identity (publishNeedNearby, a put on `quests`).

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { claimNeed, respondToNeed } from '../needs/responses.js';
import type { PublishedNeed } from '../needs/types.js';
import { reserveOffer, type ReserveResult } from '../offers/lifecycle.js';
import { needFromOffer } from '../offers/request.js';
import type { OfferRecord } from '../offers/types.js';
import type { QuestInitiator } from '../tasks/types.js';
import type { Agreement, Terms } from './types.js';

export interface AgreementIds {
  /** The need the requester publishes for an offer (unused for a need subject). */
  needId: string;
  responseId: string;
  reservationId: string;
}

export function agreementIds(a: Pick<Agreement, 'thread' | 'id'>): AgreementIds {
  const h = bytesToHex(sha256(utf8ToBytes(`${a.thread}\u0000${a.id}`))).slice(0, 16);
  return { needId: `need-neg-${h}`, responseId: `resp-neg-${h}`, reservationId: `resv-neg-${h}` };
}

export type SettlementStep = 'claim-need' | 'request-offer' | 'reserve-offer' | 'none';

/** What `me` writes to settle the agreement. */
export function settlementStep(a: Agreement, me: string): SettlementStep {
  const key = me.toLowerCase();
  if (key === a.requester.pubkey) return a.subject.kind === 'need' ? 'claim-need' : 'request-offer';
  if (key === a.provider.pubkey) return a.subject.kind === 'offer' ? 'reserve-offer' : 'none';
  return 'none';
}

/** The terms in a line, for the response's message: "2 kg · Friday · at the market · 5 EUR". */
export function formatTerms(t: Terms): string {
  const parts: string[] = [];
  if (t.quantity !== undefined) parts.push(`${t.quantity}${t.unit ? ` ${t.unit}` : ''}`);
  if (t.when) parts.push(t.when);
  if (t.where) parts.push(`at ${t.where}`);
  if (t.price !== undefined) parts.push(`${t.price}${t.currency ? ` ${t.currency}` : ''}`);
  if (t.returnBy) parts.push(`back by ${t.returnBy}`);
  return parts.join(' · ');
}

export interface SettleResult<T> {
  ok: boolean;
  record: T;
  reason?: string;
}

function answerAndClaim(need: PublishedNeed, a: Agreement, ids: AgreementIds, extra: { offerId?: string; offerHolonId?: string; reservationId?: string }, now: number): SettleResult<PublishedNeed> {
  const answered = respondToNeed(need, {
    responder: { id: a.provider.holon, holonId: a.provider.holon },
    message: formatTerms(a.terms) || undefined,
    price: a.terms.price,
    currency: a.terms.currency,
    ...extra,
    id: ids.responseId,
    now,
  });
  if (!answered.ok) return { ok: false, record: need, reason: answered.reason };
  const claimed = claimNeed(answered.need, ids.responseId, { now });
  if (!claimed.ok) return { ok: false, record: need, reason: claimed.reason };
  return { ok: true, record: claimed.need };
}

/** Requester, subject a need: answer my need with the provider's response and claim it. */
export function settleNeed(need: PublishedNeed, a: Agreement, now = Date.now()): SettleResult<PublishedNeed> {
  if (a.subject.kind !== 'need' || String(need.id) !== a.subject.id) return { ok: false, record: need, reason: 'not the agreed need' };
  const ids = agreementIds(a);
  if ((need.responses ?? []).some((r) => r.id === ids.responseId)) return { ok: true, record: need, reason: 'already settled' };
  return answerAndClaim(need, a, ids, {}, now);
}

/** Requester, subject an offer: the need for it, already answered by the provider and claimed. */
export function needForAgreedOffer(offer: OfferRecord, a: Agreement, initiator: QuestInitiator, now = Date.now()): SettleResult<PublishedNeed | null> {
  if (a.subject.kind !== 'offer' || String(offer.id) !== a.subject.id) return { ok: false, record: null, reason: 'not the agreed offer' };
  const ids = agreementIds(a);
  // The provider may have reserved for this very agreement already: those units are ours, not taken.
  const available = (offer.reservations ?? []).some((r) => r.id === ids.reservationId)
    ? { ...offer, reservations: offer.reservations.filter((r) => r.id !== ids.reservationId) }
    : offer;
  let need: PublishedNeed;
  try {
    need = needFromOffer(available, a.subject.holon, {
      holonId: a.requester.holon,
      initiator,
      quantity: a.terms.quantity,
      id: ids.needId,
      now,
    });
  } catch (err) {
    return { ok: false, record: null, reason: err instanceof Error ? err.message : String(err) };
  }
  return answerAndClaim(need, a, ids, { offerId: a.subject.id, offerHolonId: a.subject.holon, reservationId: ids.reservationId }, now);
}

/** Provider, subject an offer: reserve it for the requester's need. */
export function reserveForAgreement(offer: OfferRecord, a: Agreement, now = Date.now()): ReserveResult {
  if (a.subject.kind !== 'offer' || String(offer.id) !== a.subject.id) return { ok: false, offer, reason: 'closed' };
  const ids = agreementIds(a);
  return reserveOffer(offer, {
    needId: ids.needId,
    needHolonId: a.requester.holon,
    responseId: ids.responseId,
    quantity: a.terms.quantity ?? 1,
    id: ids.reservationId,
    now,
  });
}
