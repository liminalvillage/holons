// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { movesFor, openThread, reply, turnOf } from './compose.js';
import { foldThread, foldThreads, parseMessage, threadIdOf } from './thread.js';
import type { NegotiationMessage, NegotiationSubject, Received } from './types.js';

const A = 'a'.repeat(64); // asks: owns the need
const B = 'b'.repeat(64); // offers to help
const C = 'c'.repeat(64);
const need: NegotiationSubject = { kind: 'need', holon: 'holon-a', id: 'need-1', title: 'ladder' };

let clock = 1000;
const at = () => (clock += 10);
const from = (sender: string, message: NegotiationMessage): Received => ({ sender, message });

function opened() {
  clock = 1000;
  const m1 = openThread({ subject: need, me: B, myHolon: 'holon-b', to: A, type: 'propose', terms: { quantity: 1, when: 'Saturday' }, id: 'm1', now: at() });
  return { m1, t1: foldThread([from(B, m1)])! };
}

describe('foldThread', () => {
  it('opens a thread with the proposal on the table, turn to the other side', () => {
    const { m1, t1 } = opened();
    expect(m1.thread).toBe(threadIdOf(need, B, A));
    expect(t1).toMatchObject({ opener: B, counterpart: A, status: 'open', table: { id: 'm1', by: B } });
    expect(turnOf(t1)).toBe(A);
    expect(movesFor(t1, A)).toEqual(['inquire', 'propose', 'agree', 'decline']);
    expect(movesFor(t1, B)).toEqual(['inquire', 'propose', 'decline']);
    expect(movesFor(t1, C)).toEqual([]);
  });

  it('counter, then agree: the agreement names requester and provider', () => {
    const { m1, t1 } = opened();
    const m2 = reply(t1, { me: A, myHolon: 'holon-a', type: 'propose', terms: { quantity: 1, when: 'Sunday' }, id: 'm2', now: at() });
    const t2 = foldThread([from(B, m1), from(A, m2)])!;
    expect(t2.table).toMatchObject({ id: 'm2', by: A, terms: { when: 'Sunday' } });
    const m3 = reply(t2, { me: B, myHolon: 'holon-b', type: 'agree', id: 'm3', now: at() });
    const t3 = foldThread([from(A, m2), from(B, m3), from(B, m1)])!;
    expect(t3.status).toBe('agreed');
    expect(t3.agreement).toMatchObject({
      id: 'm3',
      terms: { quantity: 1, when: 'Sunday' },
      requester: { pubkey: A, holon: 'holon-a' },
      provider: { pubkey: B, holon: 'holon-b' },
    });
    expect(movesFor(t3, A)).toEqual([]);
  });

  it('folds the same whatever order the relays deliver', () => {
    const { m1, t1 } = opened();
    const m2 = reply(t1, { me: A, myHolon: 'holon-a', type: 'agree', id: 'm2', now: 5 }); // clock skew: earlier than m1
    const ordered = foldThread([from(B, m1), from(A, m2)]);
    const reversed = foldThread([from(A, m2), from(B, m1)]);
    expect(ordered!.status).toBe('agreed');
    expect(reversed).toEqual(ordered);
  });

  it('two counters at once: the earlier wins, the other is stale on both sides', () => {
    const { m1, t1 } = opened();
    const fromA = reply(t1, { me: A, myHolon: 'holon-a', type: 'propose', terms: { when: 'Sunday' }, id: 'x-a', now: at() });
    const fromB = reply(t1, { me: B, myHolon: 'holon-b', type: 'propose', terms: { when: 'Monday' }, id: 'x-b', now: at() });
    const t = foldThread([from(B, fromB), from(A, fromA), from(B, m1)])!;
    expect(t.table?.id).toBe('x-a');
    expect(t.rejected).toEqual([{ id: 'x-b', reason: 'stale: answers terms no longer on the table' }]);
  });

  it('refuses agreeing to your own proposal, a third key, and moves after the end', () => {
    const { m1, t1 } = opened();
    const selfAgree = { ...reply({ ...t1, table: { ...t1.table!, by: A } }, { me: B, myHolon: 'holon-b', type: 'agree', id: 's', now: at() }) };
    const intruder: NegotiationMessage = { ...m1, id: 'i', to: A, at: at() };
    const decline = reply(t1, { me: A, myHolon: 'holon-a', type: 'decline', id: 'd', now: at() });
    const late: NegotiationMessage = { ...decline, id: 'late', type: 'inquire', at: at() };
    const t = foldThread([from(B, m1), from(B, selfAgree), from(C, intruder), from(A, decline), from(A, late)])!;
    expect(t.status).toBe('declined');
    expect(t.rejected).toEqual([
      { id: 's', reason: 'cannot agree to your own proposal' },
      { id: 'i', reason: 'not a party' },
      { id: 'late', reason: 'thread already declined' },
    ]);
  });

  it('needs a valid opener: thread id bound to both keys and the subject', () => {
    const { m1 } = opened();
    expect(foldThread([from(C, m1)])).toBeNull(); // C replays B's opener as its own
    expect(foldThread([from(B, { ...m1, subject: { ...need, id: 'other' } })])).toBeNull();
  });

  it('reply refuses a move the fold would reject', () => {
    const { t1 } = opened();
    expect(() => reply(t1, { me: B, myHolon: 'holon-b', type: 'agree' })).toThrow(/not a move/);
    expect(() => reply(t1, { me: A, myHolon: 'holon-a', type: 'propose' })).toThrow(/needs terms/);
  });

  it('groups messages into threads, newest first', () => {
    const { m1 } = opened();
    const other = openThread({ subject: { ...need, id: 'need-2' }, me: C, myHolon: 'holon-c', to: A, type: 'inquire', note: 'still needed?', id: 'o1', now: 99999 });
    const threads = foldThreads([from(B, m1), from(C, other)]);
    expect(threads.map((t) => t.subject.id)).toEqual(['need-2', 'need-1']);
  });
});

describe('parseMessage', () => {
  it('drops malformed messages and fields', () => {
    const { m1 } = opened();
    expect(parseMessage(m1)).toEqual(m1);
    expect(parseMessage({ ...m1, v: 2 })).toBeNull();
    expect(parseMessage({ ...m1, type: 'pay' })).toBeNull();
    expect(parseMessage({ ...m1, to: 'npub1x' })).toBeNull();
    expect(parseMessage({ ...m1, terms: { quantity: -1 } })).toBeNull();
    expect(parseMessage({ ...m1, note: 'x'.repeat(3000) })).toBeNull();
    expect(parseMessage({ ...m1, extra: 'ignored' })).toEqual(m1);
  });
});
