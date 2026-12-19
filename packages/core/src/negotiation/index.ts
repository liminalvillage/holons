// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/negotiation — the open format two agents use to agree on a
 * need or an offer between their people.
 *
 * Messages (`inquire`, `propose`, `agree`, `decline`) travel as NIP-17 DMs
 * (`wrapNegotiation` / `unwrapNegotiation`); `foldThread` turns the messages
 * of a thread into its state the same way on both sides; `openThread` /
 * `reply` write the next message; an agreement settles through the need and
 * offer records every surface reads (`settleNeed`, `needForAgreedOffer`,
 * `reserveForAgreement`, run against a store by `settleAgreement`), each
 * side writing only its own holon. A record names the agent key to write to
 * in its `negotiate` field (`negotiationContact`). A `Drafter`
 * may suggest replies; open core ships none — the person decides.
 * See docs/second-brain-bridge.md.
 */

export {
  MOVES,
  NEGOTIATION_SUBJECT,
  NEGOTIATION_VERSION,
  type Agreement,
  type Move,
  type NegotiationMessage,
  type NegotiationSubject,
  type NegotiationThread,
  type Received,
  type TableEntry,
  type Terms,
  type ThreadStatus,
} from './types.js';

export { foldThread, foldThreads, normalizeTerms, parseMessage, threadIdOf } from './thread.js';

export { movesFor, openThread, reply, turnOf, type Draft, type Drafter, type OpenInput, type ReplyInput } from './compose.js';

export { MAX_MESSAGE_BYTES, unwrapNegotiation, wrapNegotiation } from './wire.js';

export {
  agreementIds,
  formatTerms,
  needForAgreedOffer,
  offerForAgreedNeed,
  reserveForAgreement,
  reserveForNeed,
  settleNeed,
  settlementStep,
  type AgreementIds,
  type NeedReservation,
  type SettleResult,
  type SettlementStep,
} from './settle.js';

export { NEGOTIATE_FIELD, negotiationContact, subjectOfRecord } from './contact.js';

export { settleAgreement, type SettleContext, type SettleOutcome, type SettlePorts } from './runner.js';
