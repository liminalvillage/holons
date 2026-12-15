// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The open message format two agents use to settle a need or an offer
// between their people. Messages travel as NIP-17 private DMs (the sender is
// authenticated by the seal, never by the payload); a thread is the messages
// of two keys about one record. Four moves:
//
//   inquire  ask or answer something; changes nothing on the table
//   propose  put terms on the table (the first offer, or a counter)
//   agree    accept the terms on the table, as the party who did not put them
//   decline  end the thread
//
// `prev` names the message a move answers, so both sides fold the same
// thread to the same state whatever order the relays deliver it in.

export const NEGOTIATION_VERSION = 1 as const;
/** The NIP-17 subject every negotiation message carries. */
export const NEGOTIATION_SUBJECT = 'holons/negotiation';

export const MOVES = ['inquire', 'propose', 'agree', 'decline'] as const;
export type Move = (typeof MOVES)[number];

/** The record a thread is about: a need or an offer, in its owner's holon. */
export interface NegotiationSubject {
  kind: 'need' | 'offer';
  holon: string;
  id: string;
  /** Its title, for people reading the thread. */
  title?: string;
}

/** What is on the table. Every field optional: a proposal names what matters. */
export interface Terms {
  quantity?: number;
  unit?: string;
  /** When: an ISO date or time, or a short range in words. */
  when?: string;
  /** Where the handoff happens, in words. */
  where?: string;
  price?: number;
  currency?: string;
  /** For a lend: when it comes back (ISO date). */
  returnBy?: string;
}

export interface NegotiationMessage {
  v: typeof NEGOTIATION_VERSION;
  /** Random, unique per message. */
  id: string;
  thread: string;
  type: Move;
  subject: NegotiationSubject;
  /** The other party's public key (hex). */
  to: string;
  /** The sender's holon, so the other side knows where to answer and settle. */
  holon: string;
  /** The message this one answers. Required for `agree` and for a `propose` over terms on the table. */
  prev?: string;
  terms?: Terms;
  /**
   * About a need, from the party who would give: the id of the standing offer
   * in their own holon they give from. Absent: something not listed yet.
   */
  offer?: string;
  /** Words for the person on the other side. */
  note?: string;
  /** ms since epoch, as the sender's clock says. */
  at: number;
}

/** A message with its authenticated sender (from the NIP-17 seal). */
export interface Received {
  message: NegotiationMessage;
  sender: string;
}

export type ThreadStatus = 'open' | 'agreed' | 'declined';

export interface TableEntry {
  /** The `propose` message that put the terms there. */
  id: string;
  by: string;
  terms: Terms;
}

export interface Agreement {
  /** The `agree` message id: every id the settlement derives comes from it. */
  id: string;
  thread: string;
  subject: NegotiationSubject;
  terms: Terms;
  /** About a need: the provider's standing offer it is given from, when they named one. */
  offer?: string;
  /** Who asks (holds the need) and who gives (holds or answers with the offer). */
  requester: { pubkey: string; holon: string };
  provider: { pubkey: string; holon: string };
  at: number;
}

export interface NegotiationThread {
  thread: string;
  subject: NegotiationSubject;
  /** The key that opened the thread, and the key it was opened with. */
  opener: string;
  counterpart: string;
  /** Each party's holon, as its own messages say. */
  holons: Record<string, string>;
  status: ThreadStatus;
  table?: TableEntry;
  /** About a need: the standing offer the giver last named. */
  offer?: string;
  agreement?: Agreement;
  /** The accepted messages, in causal order. */
  messages: Received[];
  /** Messages that did not fit, and why. Never acted on. */
  rejected: Array<{ id: string; reason: string }>;
}
