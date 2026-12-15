// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Folding a thread. Pure and order-free: messages are taken in causal order
// (a message only after the one its `prev` names), ties by time then id, so
// both parties — and any device of either — reach the same state from the
// same set of messages. A message that does not fit is kept in `rejected`
// with its reason, never acted on.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import {
  MOVES,
  NEGOTIATION_VERSION,
  type Agreement,
  type NegotiationMessage,
  type NegotiationSubject,
  type NegotiationThread,
  type Received,
  type Terms,
} from './types.js';

const HEX64 = /^[0-9a-f]{64}$/;
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** The id of the one thread two keys have about one record. */
export function threadIdOf(subject: Pick<NegotiationSubject, 'kind' | 'holon' | 'id'>, opener: string, counterpart: string): string {
  const s = [subject.kind, subject.holon, subject.id, opener, counterpart].join('\u0000');
  return bytesToHex(sha256(utf8ToBytes(s))).slice(0, 32);
}

/** Terms with only well-formed fields, or null when something is malformed. */
export function normalizeTerms(raw: unknown): Terms | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const t = raw as Record<string, unknown>;
  const out: Terms = {};
  if (t.quantity !== undefined) {
    if (typeof t.quantity !== 'number' || !Number.isFinite(t.quantity) || t.quantity <= 0) return null;
    out.quantity = t.quantity;
  }
  if (t.price !== undefined) {
    if (typeof t.price !== 'number' || !Number.isFinite(t.price) || t.price < 0) return null;
    out.price = t.price;
  }
  for (const [key, max] of [['unit', 32], ['when', 100], ['where', 200], ['currency', 12], ['returnBy', 40]] as const) {
    if (t[key] === undefined) continue;
    if (!str(t[key], max)) return null;
    out[key] = (t[key] as string).trim();
  }
  return out;
}

/** A message as received, checked field by field; null when it is not a negotiation message. */
export function parseMessage(raw: unknown): NegotiationMessage | null {
  if (raw == null || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (m.v !== NEGOTIATION_VERSION) return null;
  if (!str(m.id, 64) || !str(m.thread, 64) || !str(m.holon, 128) || !str(m.to, 64) || !HEX64.test(m.to)) return null;
  if (!MOVES.includes(m.type as never)) return null;
  if (typeof m.at !== 'number' || !Number.isFinite(m.at)) return null;
  const s = m.subject as Record<string, unknown> | undefined;
  if (!s || (s.kind !== 'need' && s.kind !== 'offer') || !str(s.holon, 128) || !str(s.id, 128)) return null;
  if (s.title !== undefined && !str(s.title, 200)) return null;
  if (m.prev !== undefined && !str(m.prev, 64)) return null;
  if (m.note !== undefined && (typeof m.note !== 'string' || m.note.length > 2000)) return null;
  if (m.offer !== undefined && !str(m.offer, 128)) return null;
  let terms: Terms | undefined;
  if (m.terms !== undefined) {
    const t = normalizeTerms(m.terms);
    if (!t) return null;
    terms = t;
  }
  return {
    v: NEGOTIATION_VERSION,
    id: m.id,
    thread: m.thread,
    type: m.type as NegotiationMessage['type'],
    subject: { kind: s.kind, holon: s.holon, id: s.id, ...(typeof s.title === 'string' ? { title: s.title } : {}) },
    to: m.to.toLowerCase(),
    holon: m.holon,
    ...(m.prev !== undefined ? { prev: m.prev as string } : {}),
    ...(terms ? { terms } : {}),
    ...(m.offer !== undefined ? { offer: m.offer as string } : {}),
    ...(typeof m.note === 'string' && m.note ? { note: m.note } : {}),
    at: m.at,
  };
}

const sameSubject = (a: NegotiationSubject, b: NegotiationSubject) => a.kind === b.kind && a.holon === b.holon && a.id === b.id;

/**
 * Who owns the record the thread is about: the party whose holon is the
 * subject's. When that does not single one out, the party approached.
 */
function ownerOf(t: Pick<NegotiationThread, 'subject' | 'opener' | 'counterpart' | 'holons'>): string {
  const openerOwns = t.holons[t.opener] === t.subject.holon;
  const counterpartOwns = t.holons[t.counterpart] === t.subject.holon;
  return openerOwns && !counterpartOwns ? t.opener : t.counterpart;
}

function agreementOf(t: NegotiationThread, agreeId: string, at: number): Agreement {
  const owner = ownerOf(t);
  const other = owner === t.opener ? t.counterpart : t.opener;
  // A need's owner asks; an offer's owner gives.
  const [req, prov] = t.subject.kind === 'need' ? [owner, other] : [other, owner];
  return {
    id: agreeId,
    thread: t.thread,
    subject: t.subject,
    terms: t.table!.terms,
    ...(t.offer ? { offer: t.offer } : {}),
    requester: { pubkey: req, holon: t.holons[req] ?? '' },
    provider: { pubkey: prov, holon: t.holons[prov] ?? '' },
    at,
  };
}

/** The offer a message gives from: only the giver in a thread about a need names one. */
const givenFrom = (subject: NegotiationSubject, m: NegotiationMessage): string | undefined =>
  subject.kind === 'need' && m.holon !== subject.holon ? m.offer : undefined;

/** Causal order: a message only after its `prev`; ties by time, then id. */
function causalOrder(items: Received[]): Received[] {
  const byTime = [...items].sort((a, b) => a.message.at - b.message.at || (a.message.id < b.message.id ? -1 : a.message.id > b.message.id ? 1 : 0));
  const ids = new Set(items.map((r) => r.message.id));
  const placed = new Set<string>();
  const out: Received[] = [];
  let remaining = byTime;
  while (remaining.length) {
    const next: Received[] = [];
    let progressed = false;
    for (const r of remaining) {
      const prev = r.message.prev;
      if (!prev || placed.has(prev) || !ids.has(prev)) {
        out.push(r);
        placed.add(r.message.id);
        progressed = true;
      } else {
        next.push(r);
      }
    }
    if (!progressed) {
      // A cycle of prevs: take the rest by time; the fold rejects what does not fit.
      out.push(...next);
      break;
    }
    remaining = next;
  }
  return out;
}

/**
 * Fold the messages of one thread. `items` may hold other threads' messages
 * and duplicates: only the thread of the earliest opener (or `threadId`) is
 * folded. Returns null when there is no valid opener.
 */
export function foldThread(items: readonly Received[], threadId?: string): NegotiationThread | null {
  const unique = new Map<string, Received>();
  for (const r of items) {
    const message = parseMessage(r.message);
    if (!message || !HEX64.test(r.sender)) continue;
    if (threadId && message.thread !== threadId) continue;
    if (!unique.has(message.id)) unique.set(message.id, { message, sender: r.sender.toLowerCase() });
  }
  const ordered = causalOrder([...unique.values()]);

  let t: NegotiationThread | null = null;
  for (const r of ordered) {
    const m = r.message;
    if (!t) {
      if ((m.type !== 'inquire' && m.type !== 'propose') || m.prev) continue;
      if (m.to === r.sender) continue;
      if (m.thread !== threadIdOf(m.subject, r.sender, m.to)) continue;
      if (m.type === 'propose' && !m.terms) continue;
      t = {
        thread: m.thread,
        subject: m.subject,
        opener: r.sender,
        counterpart: m.to,
        holons: { [r.sender]: m.holon },
        status: 'open',
        messages: [r],
        rejected: [],
      };
      if (m.type === 'propose') t.table = { id: m.id, by: r.sender, terms: m.terms! };
      const from = givenFrom(t.subject, m);
      if (from) t.offer = from;
      continue;
    }
    if (m.thread !== t.thread) continue;
    const reject = (reason: string) => t!.rejected.push({ id: m.id, reason });
    const parties = [t.opener, t.counterpart];
    if (!parties.includes(r.sender)) {
      reject('not a party');
      continue;
    }
    const other = r.sender === t.opener ? t.counterpart : t.opener;
    if (m.to !== other) {
      reject('addressed to someone else');
      continue;
    }
    if (!sameSubject(m.subject, t.subject)) {
      reject('another subject');
      continue;
    }
    if (t.status !== 'open') {
      reject(`thread already ${t.status}`);
      continue;
    }
    if (t.holons[r.sender] && t.holons[r.sender] !== m.holon) {
      reject('holon changed');
      continue;
    }
    switch (m.type) {
      case 'inquire':
        break;
      case 'propose':
        if (!m.terms) {
          reject('a proposal needs terms');
          continue;
        }
        if (t.table && m.prev !== t.table.id) {
          reject('stale: answers terms no longer on the table');
          continue;
        }
        t.table = { id: m.id, by: r.sender, terms: m.terms };
        break;
      case 'agree':
        if (!t.table) {
          reject('nothing on the table');
          continue;
        }
        if (t.table.by === r.sender) {
          reject('cannot agree to your own proposal');
          continue;
        }
        if (m.prev !== t.table.id) {
          reject('stale: agrees to terms no longer on the table');
          continue;
        }
        t.holons[r.sender] = m.holon;
        if (givenFrom(t.subject, m)) t.offer = m.offer;
        t.status = 'agreed';
        t.agreement = agreementOf(t, m.id, m.at);
        break;
      case 'decline':
        t.status = 'declined';
        break;
    }
    t.holons[r.sender] = m.holon;
    const from = givenFrom(t.subject, m);
    if (from) t.offer = from;
    t.messages.push(r);
  }
  return t;
}

/** Group received messages into folded threads, newest activity first. */
export function foldThreads(items: readonly Received[]): NegotiationThread[] {
  const byThread = new Map<string, Received[]>();
  for (const r of items) {
    const id = (r.message as { thread?: unknown })?.thread;
    if (typeof id !== 'string') continue;
    byThread.set(id, [...(byThread.get(id) ?? []), r]);
  }
  const out: NegotiationThread[] = [];
  for (const [id, list] of byThread) {
    const t = foldThread(list, id);
    if (t) out.push(t);
  }
  const last = (t: NegotiationThread) => t.messages.at(-1)?.message.at ?? 0;
  return out.sort((a, b) => last(b) - last(a));
}
