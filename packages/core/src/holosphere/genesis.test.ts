// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Core read enforcement under the genesis rule (holosphere/genesis.js): a
 * backdated `_members` genesis by a stranger — as it arrives from an open
 * relay — never becomes the founder in `resolveHolonAuthority`,
 * `readMembersLog`, `writeAcceptance` or an enforced read.
 */

import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { buildEvent } from 'holosphere/nostr-events.js';
import { createHoloSphere } from './factory.js';
import { resolveHolonAuthority, writeAcceptance } from './authority.js';
import { actorsFromMembersLog, readMembersLog } from '../protocol/membership.js';
import { foundNewHolon } from '../protocol/founding.js';
import { tenantFactoryOptions, parseGenesisAuthorities } from '../tenant/policy.js';
import { testKey } from '../protocol/testing.js';

const APP = 'genesis-core-test';
const T0 = 1_760_000_000;
const NOW = Number.MAX_SAFE_INTEGER;

const sphere = (sk: Uint8Array, extra: Record<string, unknown> = {}) =>
  createHoloSphere({ appName: APP, privateKey: bytesToHex(sk), store: { adapter: 'memory' }, ...extra });
const signed = (sk: Uint8Array, holon: string, lens: string, item: Record<string, unknown>, at: number) =>
  buildEvent({ holon, lens, item, sk, created_at: at, extraTags: [['n', APP]] });

/** The stranger's backdated takeover, applied as an open relay would deliver it. */
function forge(hs: { store: { apply(e: unknown, o?: unknown): unknown } }, holon: string, attacker: { sk: Uint8Array; pk: string }, accomplice: string) {
  const past = T0 - 365 * 86400;
  for (const e of [
    signed(attacker.sk, holon, '_members', { id: 'genesis', op: 'genesis', role: 'admin' }, past),
    signed(attacker.sk, holon, '_members', { id: `add:${accomplice}`, op: 'add', pubkey: accomplice, role: 'admin' }, past + 1),
    signed(attacker.sk, holon, 'settings', { id: holon, holonPubkey: attacker.pk }, past),
    signed(attacker.sk, holon, 'quests', { id: 'forged', title: 'forged' }, past + 2),
  ]) hs.store.apply(e, { origin: 'remote' });
}

describe('genesis rule in core read enforcement', () => {
  it('a self-certifying holon keeps its founder in every core reader', async () => {
    const founder = testKey(), member = testKey(), attacker = testKey(), accomplice = testKey();
    const hs = sphere(founder.sk);
    await hs.ready();
    const { holon: H } = await foundNewHolon(hs, { name: 'Acme', members: [[member.pk, 'member']] });
    await hs.put(H, 'quests', { id: 'real', title: 'real' });
    forge(hs as never, H, attacker, accomplice.pk);

    const a = resolveHolonAuthority(hs, H);
    expect(a.anchor).toBe(founder.pk);
    expect(a.actors!.source).toBe('log');
    expect(a.actors!.isAcceptedAt(member.pk, NOW)).toBe(true);
    expect(a.actors!.isAcceptedAt(attacker.pk, NOW)).toBe(false);
    expect(a.actors!.isAcceptedAt(accomplice.pk, NOW)).toBe(false);
    // Every domain that folds the log itself gets the admitted envelopes.
    expect(actorsFromMembersLog(await readMembersLog(hs, H))!.genesis).toBe(founder.pk);
    // Where a key stands, as a UI asks.
    expect((await writeAcceptance(hs, H, accomplice.pk)).status).toBe('held');
    expect(await writeAcceptance(hs, H, founder.pk)).toMatchObject({ status: 'accepted', anchor: founder.pk });
    // An enforced read shows the founder's record and not the forged one.
    const ids = ((await hs.getAll(H, 'quests')) as Array<{ id: string }>).map((q) => q.id);
    expect(ids).toEqual(['real']);
    await hs.close();
  });

  it('a Telegram-born holon with HOLONS_GENESIS_AUTHORITIES: only the bot founds it', async () => {
    const bot = testKey(), attacker = testKey(), accomplice = testKey(), reader = testKey();
    const H = '-1004445556667';
    const opts = tenantFactoryOptions({ env: { HOLONS_GENESIS_AUTHORITIES: bot.pk } });
    expect(opts.genesis).toEqual({ authorities: [bot.pk] });
    const hs = sphere(reader.sk, { genesis: opts.genesis });
    await hs.ready();
    forge(hs as never, H, attacker, accomplice.pk);
    // Nobody the rule accepts founded it yet, and the forged settings anchor is not one either.
    expect(resolveHolonAuthority(hs, H)).toEqual({ anchor: null, actors: null });
    hs.store.apply(signed(bot.sk, H, '_members', { id: 'genesis', op: 'genesis', role: 'admin' }, T0), { origin: 'remote' });
    const a = resolveHolonAuthority(hs, H);
    expect(a.anchor).toBe(bot.pk);
    expect(a.actors!.isAcceptedAt(accomplice.pk, NOW)).toBe(false);
    await hs.close();
  });

  it('a personal holon is its own key, whatever genesis turns up', async () => {
    const person = testKey(), attacker = testKey(), accomplice = testKey();
    const hs = sphere(testKey().sk);
    await hs.ready();
    forge(hs as never, person.pk, attacker, accomplice.pk);
    expect(await readMembersLog(hs, person.pk)).toHaveLength(1); // the add op only, no genesis
    expect(actorsFromMembersLog(await readMembersLog(hs, person.pk))).toBeNull();
    const a = resolveHolonAuthority(hs, person.pk);
    expect(a.anchor).toBe(person.pk);
    expect(a.actors!.isAcceptedAt(accomplice.pk, NOW)).toBe(false);
    await hs.close();
  });

  it('a legacy holon is pinned on first fold and reports a later, earlier-dated genesis', async () => {
    const founder = testKey(), attacker = testKey(), accomplice = testKey();
    const H = 'holon_legacycore2345';
    const reports: unknown[] = [];
    const hs = sphere(testKey().sk, { genesis: { onConflict: (r: unknown) => reports.push(r) } });
    await hs.ready();
    hs.store.apply(signed(founder.sk, H, '_members', { id: 'genesis', op: 'genesis', role: 'admin' }, T0), { origin: 'remote' });
    expect(resolveHolonAuthority(hs, H).anchor).toBe(founder.pk);
    forge(hs as never, H, attacker, accomplice.pk);
    const a = resolveHolonAuthority(hs, H);
    expect(a.anchor).toBe(founder.pk);
    expect(a.actors!.isAcceptedAt(accomplice.pk, NOW)).toBe(false);
    expect(reports).toEqual([{ holon: H, founder: founder.pk, ignored: [attacker.pk] }]);
    await hs.close();
  });
});

describe('HOLONS_GENESIS_AUTHORITIES', () => {
  it('parses a list of hex keys, with the VITE_ prefix in a browser build', () => {
    const a = testKey().pk, b = testKey().pk;
    expect(parseGenesisAuthorities(`${a}, ${b.toUpperCase()} ${a}`)).toEqual([a, b]);
    expect(parseGenesisAuthorities('')).toEqual([]);
    expect(() => parseGenesisAuthorities('npub1nope')).toThrow(/64-hex/);
    expect(tenantFactoryOptions({ prefix: 'VITE_', env: { VITE_HOLONS_GENESIS_AUTHORITIES: a } }).genesis).toEqual({ authorities: [a] });
    expect(tenantFactoryOptions({ env: {} }).genesis).toBeUndefined();
  });
});
