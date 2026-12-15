// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The agent's side of a negotiation, without a relay or a server: read the
// gift wraps addressed to the person's key, keep the negotiation messages
// about their records (or threads they opened), fold them into threads with
// core, send only what the person writes or approves, and settle every
// agreement into the person's own holon. Nothing is sent on its own: a
// drafter (none in open core) may only suggest.

import { pubkeyOfSecret } from '@holons/core/auth';
import {
  foldThreads,
  movesFor,
  negotiationContact,
  openThread,
  reply,
  settleAgreement,
  subjectOfRecord,
  threadIdOf,
  turnOf,
  unwrapNegotiation,
  wrapNegotiation,
  type Draft,
  type Drafter,
  type Move,
  type NegotiationMessage,
  type NegotiationThread,
  type SettleOutcome,
  type SettlePorts,
  type Terms,
} from '@holons/core/negotiation';
import type { NostrEventLike } from '@holons/core/nostr';
import { normalizeOffer, remainingSupply } from '@holons/core/offers';
import type { Quest, QuestInitiator } from '@holons/core/tasks';
import type { BridgeState, NegotiationState } from './state.js';

/** NIP-59 wraps carry a created_at up to two days in the past: listen from that far behind. */
const WRAP_SKEW_SEC = 3 * 24 * 3600;
/** On the first start, how far back to read. */
const FIRST_LOOKBACK_SEC = 30 * 24 * 3600;
const MAX_MESSAGES = 5000;
const MAX_PER_THREAD = 200;

export interface NegotiatorPorts extends SettlePorts {
  /** Publish signed events on the relay set. */
  publish(events: NostrEventLike[]): void;
  /** Live: every kind-1059 wrap addressed to `pubkey` since `sinceSec`. Returns close. */
  listen(pubkey: string, sinceSec: number, onWrap: (wrap: NostrEventLike) => void): () => void;
  /** The person's own standing offers, to give from. */
  offers?(): Promise<StandingOffer[]>;
  /** The agent a holon names for records that name none (`settings.site.agent`). */
  agentOf?(holon: string): Promise<string | null>;
}

/** An offer of mine with something left to give. */
export interface StandingOffer {
  id: string;
  title: string;
  left: number;
  unit: string;
}

export interface NegotiatorOptions {
  secret: string;
  myHolon: string;
  initiator: QuestInitiator;
  state: BridgeState;
  save(state: BridgeState): Promise<void>;
  ports: NegotiatorPorts;
  drafter?: Drafter;
  log?: (line: string) => void;
  now?: () => number;
}

export interface ThreadView extends NegotiationThread {
  /** The other party's key. */
  other: string;
  moves: Move[];
  turn: 'me' | 'them' | null;
  draft?: Draft;
  settlement?: NegotiationState['settlements'][string];
}

export interface MoveInput {
  type: Move;
  terms?: Terms;
  /** About their need: which of my standing offers I give from (none: something not listed). */
  offer?: string;
  note?: string;
}

export interface Negotiator {
  me: string;
  /** Start listening on the relays; returns stop. */
  start(): () => void;
  /** Take in one gift wrap; true when it was a new negotiation message kept. */
  receive(wrap: NostrEventLike): Promise<boolean>;
  threads(): ThreadView[];
  /** What I could give from. */
  offers(): Promise<StandingOffer[]>;
  /** Open a thread about a record in any holon that names an agent key. */
  open(holon: string, id: string, input: MoveInput & { type: 'inquire' | 'propose' }): Promise<NegotiationMessage>;
  /** Send my next move in a thread. */
  send(thread: string, input: MoveInput): Promise<NegotiationMessage>;
  discardDraft(thread: string): Promise<boolean>;
  /** Settle every agreement not settled yet on my side. */
  settle(): Promise<SettleOutcome[]>;
}

/** An amount without a unit takes the record's own ("2" of a 2 kg offer is 2 kg). */
function withUnit(terms: Terms | undefined, record: Quest): Terms | undefined {
  if (!terms || terms.quantity === undefined || terms.unit) return terms;
  const unit = (record.supply ?? record.demand)?.unit;
  return typeof unit === 'string' && unit && unit !== 'one' ? { ...terms, unit } : terms;
}

export function createNegotiator(opts: NegotiatorOptions): Negotiator {
  const { state, ports } = opts;
  const me = pubkeyOfSecret(opts.secret);
  const now = opts.now ?? Date.now;
  const log = opts.log ?? (() => {});
  const n = state.negotiation;
  const seenWraps = new Set<string>();
  let running: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = running.then(fn, fn);
    running = next.catch(() => undefined);
    return next;
  };

  const fold = () => foldThreads(n.messages);
  const findThread = (id: string) => fold().find((t) => t.thread === id) ?? null;
  const hasMessage = (id: string, sender: string) => n.messages.some((r) => r.message.id === id && r.sender === sender);

  /** Mine to keep: a thread I am in, about my holon's record or opened by me. */
  const concernsMe = (m: NegotiationMessage, sender: string): boolean => {
    if (sender === me) return true;
    if (m.to !== me) return false;
    return m.subject.holon === opts.myHolon || m.thread === threadIdOf(m.subject, me, sender);
  };

  const keep = (m: NegotiationMessage, sender: string): boolean => {
    if (hasMessage(m.id, sender) || !concernsMe(m, sender)) return false;
    if (n.messages.length >= MAX_MESSAGES) return false;
    if (n.messages.filter((r) => r.message.thread === m.thread).length >= MAX_PER_THREAD) return false;
    n.messages.push({ message: m, sender });
    return true;
  };

  const settleAll = async (): Promise<SettleOutcome[]> => {
    const out: SettleOutcome[] = [];
    for (const t of fold()) {
      const a = t.agreement;
      if (!a || n.settlements[a.id]?.done) continue;
      try {
        const r = await settleAgreement(a, ports, { me, myHolon: opts.myHolon, initiator: opts.initiator, now: now() });
        n.settlements[a.id] = { done: r.done, ...(r.reason ? { reason: r.reason } : {}), ...(r.wrote ? { wrote: r.wrote } : {}), at: now() };
        if (r.wrote) log(`settled "${a.subject.title ?? a.subject.id}": wrote ${r.wrote.id}`);
        out.push(r);
      } catch (err) {
        n.settlements[a.id] = { done: false, reason: err instanceof Error ? err.message : String(err), at: now() };
      }
    }
    return out;
  };

  /** Ask the drafter (when there is one) for a reply wherever it is my turn; drop drafts the thread outgrew. */
  const suggest = async () => {
    const threads = fold();
    const last = new Map(threads.map((t) => [t.thread, t.messages.at(-1)?.message.id ?? '']));
    n.drafts = n.drafts.filter((d) => last.get(d.thread) === d.basedOn);
    if (!opts.drafter) return;
    for (const t of threads) {
      if (turnOf(t) !== me || n.drafts.some((d) => d.thread === t.thread)) continue;
      const draft = await opts.drafter.draft(t, me).catch(() => null);
      if (draft && movesFor(t, me).includes(draft.type)) n.drafts.push({ thread: t.thread, basedOn: last.get(t.thread)!, draft });
    }
  };

  const afterChange = async () => {
    await settleAll();
    await suggest();
    await opts.save(state);
  };

  const sendMessage = async (message: NegotiationMessage) => {
    ports.publish(wrapNegotiation(opts.secret, message));
    keep(message, me);
    await afterChange();
    return message;
  };

  const receive = (wrap: NostrEventLike) =>
    serial(async () => {
      const id = String(wrap?.id ?? '');
      if (!id || seenWraps.has(id)) return false;
      seenWraps.add(id);
      const got = unwrapNegotiation(wrap, opts.secret);
      const at = Number(wrap.created_at) || 0;
      if (at > n.since) n.since = at;
      if (!got || !keep(got.message, got.sender)) return false;
      if (got.sender !== me) log(`message from ${got.sender.slice(0, 8)}…: ${got.message.type} about "${got.message.subject.title ?? got.message.subject.id}"`);
      await afterChange();
      return true;
    });

  /** Never promise from an offer more than it has left. */
  const checkOffer = async (offerId: string, terms: Terms | undefined) => {
    const offer = normalizeOffer(await ports.get(opts.myHolon, offerId), now());
    if (!offer || (offer.status !== 'open' && offer.status !== 'reserved')) throw new Error('The offer you give from is not open any more.');
    const { unit } = offer.supply;
    if (terms?.unit && terms.unit.trim().toLowerCase() !== unit.trim().toLowerCase()) throw new Error(`"${offer.title}" is counted in ${unit}, not ${terms.unit}.`);
    const left = remainingSupply(offer);
    const asked = terms?.quantity ?? (left > 0 ? 0 : 1);
    if (asked > left) throw new Error(`"${offer.title}" has only ${left}${unit === 'one' ? '' : ` ${unit}`} left to promise.`);
  };

  const open = (holon: string, id: string, input: MoveInput & { type: 'inquire' | 'propose' }) =>
    serial(async () => {
      const record = await ports.get(holon, id);
      if (!record) throw new Error('No such record (yet): check the holon and the id.');
      const subject = subjectOfRecord(record, holon);
      if (!subject) throw new Error('That record is neither a need nor an offer.');
      const to = negotiationContact(record) ?? negotiationContact(null, await ports.agentOf?.(holon));
      if (!to) throw new Error('That record names no agent to negotiate with.');
      if (to === me) throw new Error('That record is yours.');
      const existing = findThread(threadIdOf(subject, me, to)) ?? findThread(threadIdOf(subject, to, me));
      if (existing) throw new Error(existing.status === 'open' ? 'You are already talking about it: answer in that conversation.' : `That conversation is ${existing.status}.`);
      const terms = withUnit(input.terms, record);
      const offer = subject.kind === 'need' ? input.offer : undefined;
      if (offer) await checkOffer(offer, terms);
      return sendMessage(openThread({ subject, me, myHolon: opts.myHolon, to, type: input.type, terms, offer, note: input.note, now: now() }));
    });

  const send = (threadId: string, input: MoveInput) =>
    serial(async () => {
      const t = findThread(threadId);
      if (!t) throw new Error('No such conversation.');
      const giving = t.subject.kind === 'need' && t.subject.holon !== opts.myHolon;
      const offer = giving ? (input.offer ?? t.offer) : undefined;
      const record = input.terms ? await ports.get(t.subject.holon, t.subject.id) : null;
      const terms = record ? withUnit(input.terms, record) : input.terms;
      if (offer && (input.type === 'propose' || input.type === 'agree')) await checkOffer(offer, input.type === 'agree' ? t.table?.terms : terms);
      return sendMessage(reply(t, { me, myHolon: opts.myHolon, type: input.type, terms, offer: giving ? input.offer : undefined, note: input.note, now: now() }));
    });

  const discardDraft = (threadId: string) =>
    serial(async () => {
      const before = n.drafts.length;
      n.drafts = n.drafts.filter((d) => d.thread !== threadId);
      await opts.save(state);
      return n.drafts.length < before;
    });

  const threads = (): ThreadView[] =>
    fold().map((t) => {
      const turn = turnOf(t);
      return {
        ...t,
        other: t.opener === me ? t.counterpart : t.opener,
        moves: movesFor(t, me),
        turn: turn === null ? null : turn === me ? 'me' : 'them',
        ...(n.drafts.find((d) => d.thread === t.thread) ? { draft: n.drafts.find((d) => d.thread === t.thread)!.draft } : {}),
        ...(t.agreement && n.settlements[t.agreement.id] ? { settlement: n.settlements[t.agreement.id] } : {}),
      };
    });

  const start = () => {
    const since = n.since ? Math.max(0, n.since - WRAP_SKEW_SEC) : Math.floor(now() / 1000) - FIRST_LOOKBACK_SEC;
    return ports.listen(me, since, (wrap) => {
      receive(wrap).catch((err) => log(`could not read a message: ${err instanceof Error ? err.message : String(err)}`));
    });
  };

  return { me, start, receive, threads, offers: async () => (await ports.offers?.()) ?? [], open, send, discardDraft, settle: () => serial(async () => {
    const out = await settleAll();
    await opts.save(state);
    return out;
  }) };
}
