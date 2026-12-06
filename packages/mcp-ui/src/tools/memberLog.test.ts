// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { appendLog, mayUseInstanceKey, memberSignerOf, signsFor } from './memberLog.js';
import type { ToolDeps } from './index.js';

const BOT = 'b'.repeat(64);
const ADA = 'a'.repeat(64);

function host() {
  const appended: unknown[] = [];
  const signed: Array<{ pubkey: string; tags: string[][]; content: string }> = [];
  const hs = {
    currentPubkey: BOT,
    appname: 'TestApp',
    append: async (holon: string, lens: string, item: unknown, opts: { refs?: unknown }) => {
      appended.push({ holon, lens, item, opts });
      return { id: 'bot-event', pubkey: BOT, created_at: 1 };
    },
    appendSigned: async (event: never) => {
      signed.push(event);
    },
  };
  return { hs, appended, signed };
}

const signer = (pubkey: string) => ({
  pubkey,
  sign: (t: { kind: number; tags: string[][]; content: string; created_at: number }) => ({ ...t, id: 'member-event', pubkey, sig: 's' }),
});

const deps = (s: unknown): ToolDeps => ({ getHoloSphere: async () => null, resolveActor: () => ({ id: 'x' }) as never, getActorSigner: () => s as never });

describe('member-signed log entries', () => {
  it('has no member signer without custody, or when the actor is the instance key', () => {
    const { hs } = host();
    expect(memberSignerOf({ getHoloSphere: async () => null, resolveActor: () => ({ id: 'x' }) as never }, hs)).toBeNull();
    expect(memberSignerOf(deps(null), hs)).toBeNull();
    expect(memberSignerOf(deps(signer(BOT.toUpperCase())), hs)).toBeNull();
    expect(memberSignerOf(deps(signer(ADA)), hs)?.pubkey).toBe(ADA);
  });

  it('a signer signs for the party that is its own key, nobody else', () => {
    expect(signsFor(signer(ADA) as never, ADA.toUpperCase())).toBe(true);
    expect(signsFor(signer(ADA) as never, 'c'.repeat(64))).toBe(false);
    expect(signsFor(null, ADA)).toBe(false);
  });

  it('signs as the member and hands the event to the store, tagged for its holon and lens', async () => {
    const { hs, appended, signed } = host();
    const event = await appendLog(hs, 'h1', 'flow_claims', { item: { type: 'claim', party: ADA, amount: 5 }, refs: { basis: ['e1'] } }, signer(ADA) as never);
    expect(event).toMatchObject({ id: 'member-event', pubkey: ADA });
    expect(appended).toEqual([]);
    expect(signed).toHaveLength(1);
    expect(signed[0].tags).toEqual([['h', 'h1'], ['l', 'flow_claims'], ['e', 'e1', '', 'basis'], ['n', 'TestApp']]);
    expect(JSON.parse(signed[0].content)).toEqual({ type: 'claim', party: ADA, amount: 5 });
  });

  it('falls to the instance key when no member signs', async () => {
    const { hs, appended, signed } = host();
    const event = await appendLog(hs, 'h1', 'flow_claims', { item: { type: 'claim' } }, null);
    expect(event.pubkey).toBe(BOT);
    expect(appended).toHaveLength(1);
    expect(signed).toEqual([]);
  });

  it("an attester's word is never the instance key's for a chat member", () => {
    expect(mayUseInstanceKey(undefined)).toBe(true);
    expect(mayUseInstanceKey(true)).toBe(true);
    expect(mayUseInstanceKey(false)).toBe(false);
  });
});
