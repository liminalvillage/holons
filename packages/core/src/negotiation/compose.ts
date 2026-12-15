// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writing the next message. `movesFor` says what a party may send now;
// `openThread` and `reply` build a message the fold will accept, or throw
// with the reason it would not. Who decides WHAT to send is a `Drafter`: in
// open core that is the person (the runner stages each draft for approval);
// another layer may bring its own drafter without changing the format.

import { bytesToHex, randomBytes } from '@noble/hashes/utils';
import { normalizeTerms, threadIdOf } from './thread.js';
import { NEGOTIATION_VERSION, type Move, type NegotiationMessage, type NegotiationSubject, type NegotiationThread, type Terms } from './types.js';

const newId = (): string => bytesToHex(randomBytes(16));

export interface OpenInput {
  subject: NegotiationSubject;
  /** My public key and holon. */
  me: string;
  myHolon: string;
  /** The key of the person I approach (the record's owner, usually). */
  to: string;
  type: 'inquire' | 'propose';
  terms?: Terms;
  /** About their need: my standing offer I give from. */
  offer?: string;
  note?: string;
  id?: string;
  now?: number;
}

function cleanTerms(terms: Terms | undefined): Terms | undefined {
  if (terms === undefined) return undefined;
  const t = normalizeTerms(terms);
  if (!t) throw new Error('negotiation: malformed terms');
  return t;
}

/** The first message of a thread. */
export function openThread(input: OpenInput): NegotiationMessage {
  const me = input.me.toLowerCase();
  const to = input.to.toLowerCase();
  if (me === to) throw new Error('negotiation: cannot open a thread with yourself');
  const terms = cleanTerms(input.terms);
  if (input.type === 'propose' && !terms) throw new Error('negotiation: a proposal needs terms');
  return {
    v: NEGOTIATION_VERSION,
    id: input.id ?? newId(),
    thread: threadIdOf(input.subject, me, to),
    type: input.type,
    subject: input.subject,
    to,
    holon: input.myHolon,
    ...(terms ? { terms } : {}),
    ...(input.offer ? { offer: input.offer } : {}),
    ...(input.note ? { note: input.note } : {}),
    at: input.now ?? Date.now(),
  };
}

/** What `me` may send in this thread now. */
export function movesFor(thread: NegotiationThread, me: string): Move[] {
  const key = me.toLowerCase();
  if (thread.status !== 'open' || (key !== thread.opener && key !== thread.counterpart)) return [];
  const moves: Move[] = ['inquire', 'propose'];
  if (thread.table && thread.table.by !== key) moves.push('agree');
  moves.push('decline');
  return moves;
}

/** Whose turn it is: whoever must answer the terms on the table, else whoever did not speak last. */
export function turnOf(thread: NegotiationThread): string | null {
  if (thread.status !== 'open') return null;
  if (thread.table) return thread.table.by === thread.opener ? thread.counterpart : thread.opener;
  const last = thread.messages.at(-1);
  if (!last) return null;
  return last.sender === thread.opener ? thread.counterpart : thread.opener;
}

export interface ReplyInput {
  me: string;
  myHolon: string;
  type: Move;
  terms?: Terms;
  /** About their need: my standing offer I give from. */
  offer?: string;
  note?: string;
  id?: string;
  now?: number;
}

/** The next message from `me`, built so the fold accepts it. */
export function reply(thread: NegotiationThread, input: ReplyInput): NegotiationMessage {
  const me = input.me.toLowerCase();
  if (!movesFor(thread, me).includes(input.type)) {
    throw new Error(`negotiation: ${input.type} is not a move you can make now`);
  }
  const terms = cleanTerms(input.terms);
  if (input.type === 'propose' && !terms) throw new Error('negotiation: a proposal needs terms');
  const to = me === thread.opener ? thread.counterpart : thread.opener;
  const lastId = thread.messages.at(-1)?.message.id;
  // A proposal or agreement answers the terms on the table; anything else answers the last message.
  const prev = input.type === 'agree' || (input.type === 'propose' && thread.table) ? thread.table!.id : lastId;
  return {
    v: NEGOTIATION_VERSION,
    id: input.id ?? newId(),
    thread: thread.thread,
    type: input.type,
    subject: thread.subject,
    to,
    holon: input.myHolon,
    ...(prev ? { prev } : {}),
    ...(input.type !== 'agree' && terms ? { terms } : {}),
    ...(input.offer ? { offer: input.offer } : {}),
    ...(input.note ? { note: input.note } : {}),
    at: input.now ?? Date.now(),
  };
}

/** A proposed next message, for a person (or a policy) to approve before it is sent. */
export interface Draft {
  type: Move;
  terms?: Terms;
  note?: string;
  /** Why the drafter suggests it, in words. */
  why?: string;
}

/**
 * Who suggests the next message. Open core ships none: the person writes
 * each reply, and the runner stages it for approval. A drafter only ever
 * suggests; sending stays the runner's decision.
 */
export interface Drafter {
  draft(thread: NegotiationThread, me: string): Promise<Draft | null>;
}
