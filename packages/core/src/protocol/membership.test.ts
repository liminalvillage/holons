// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { createHoloSphere } from '../holosphere/factory.js';
import { actorsFromMembersLog, bootstrapActors, isAmbassadorOf, nextMembersAt, readMembersLog, resolveAcceptedActors, seatAuthors, seatMembers, syncMembersLog } from './membership.js';
import { membershipOp, shuffled, testKey } from './testing.js';

const T0 = 1_760_000_000;
const holon = testKey();
const alice = testKey();
const bob = testKey();

describe('actorsFromMembersLog', () => {
  const log = [
    membershipOp({ sk: holon.sk, op: 'genesis', created_at: T0 }),
    membershipOp({ sk: holon.sk, op: 'add', pubkey: alice.pk, role: 'member', created_at: T0 + 10 }),
    membershipOp({ sk: holon.sk, op: 'add', pubkey: bob.pk, role: 'admin', created_at: T0 + 20 }),
    membershipOp({ sk: bob.sk, op: 'remove', pubkey: alice.pk, created_at: T0 + 30 }),
    membershipOp({ sk: alice.sk, op: 'add', pubkey: alice.pk, role: 'admin', created_at: T0 + 40 }), // not an ambassador: no effect
  ];

  it('folds genesis + ambassador-gated ops, as of time', () => {
    const actors = actorsFromMembersLog(shuffled(log), holon.pk)!;
    expect(actors.source).toBe('log');
    expect(actors.genesis).toBe(holon.pk);
    expect(actors.isAcceptedAt(alice.pk, T0 + 5)).toBe(false);
    expect(actors.isAcceptedAt(alice.pk, T0 + 15)).toBe(true);
    expect(actors.roleAt(alice.pk, T0 + 15)).toBe('member');
    // The anchor is not as-of-time: the genesis key speaks for the holon
    // before it founded the log too (a late-founded log keeps its history).
    expect(actors.isAcceptedAt(holon.pk, T0 - 100)).toBe(true);
    expect(actors.roleAt(holon.pk, T0 - 100)).toBe('admin');
    expect(actors.isAcceptedAt(bob.pk, T0 + 15)).toBe(false); // everyone else waits for their add
    expect(actors.isAcceptedAt(alice.pk, T0 + 35)).toBe(false); // removed by bob, an ambassador
    expect(actors.isAcceptedAt(alice.pk, T0 + 45)).toBe(false); // her own re-add does not count
    expect(actors.roleAt(bob.pk, T0 + 25)).toBe('admin');
    expect(actors.roleAt(holon.pk, T0)).toBe('admin');
  });

  it('is null without a genesis, and a pinned genesis ignores an impostor', () => {
    expect(actorsFromMembersLog(log.slice(1))).toBeNull();
    const impostor = testKey();
    const fake = membershipOp({ sk: impostor.sk, op: 'genesis', created_at: T0 - 100 });
    expect(actorsFromMembersLog([fake, ...log], holon.pk)!.genesis).toBe(holon.pk);
    expect(actorsFromMembersLog([fake, ...log])!.genesis).toBe(impostor.pk); // TOFU: earliest wins
  });
});

describe('bootstrap + resolve', () => {
  it('a bootstrap list is time-blind and provisional', () => {
    const a = bootstrapActors({ members: [alice.pk], ambassadors: [holon.pk], genesis: holon.pk });
    expect(a.source).toBe('bootstrap');
    expect(a.isAcceptedAt(alice.pk, 0)).toBe(true);
    expect(a.roleAt(alice.pk, 0)).toBe('member');
    expect(a.roleAt(holon.pk, 0)).toBe('admin');
    expect(a.roleAt(bob.pk, 0)).toBeNull();
  });

  it('resolve prefers a founded log, falls back to bootstrap', () => {
    const founded = resolveAcceptedActors({
      membersLog: [membershipOp({ sk: holon.sk, op: 'genesis', created_at: T0 })],
      genesis: holon.pk,
      bootstrap: { members: [bob.pk] },
    });
    expect(founded.source).toBe('log');
    expect(founded.isAcceptedAt(bob.pk, T0)).toBe(false);
    const provisional = resolveAcceptedActors({ membersLog: [], bootstrap: { members: [bob.pk] } });
    expect(provisional.source).toBe('bootstrap');
    expect(provisional.isAcceptedAt(bob.pk, T0)).toBe(true);
  });
});

describe('syncMembersLog', () => {
  it('founds once, then adds, re-roles and removes the difference', async () => {
    const hs = createHoloSphere({ appName: 'members-sync-test', privateKey: bytesToHex(holon.sk), store: { adapter: 'memory' } });
    const H = 'h-sync';
    const first = await syncMembersLog(hs, H, new Map([[alice.pk, 'member'], [bob.pk, 'admin']]));
    expect(first).toEqual({ founded: true, added: [alice.pk, bob.pk], removed: [], changed: [] });
    expect(await hs.getMembers(H)).toEqual(new Map([[holon.pk, 'admin'], [alice.pk, 'member'], [bob.pk, 'admin']]));

    const again = await syncMembersLog(hs, H, new Map([[alice.pk, 'member'], [bob.pk, 'admin']]));
    expect(again).toEqual({ founded: false, added: [], removed: [], changed: [] });

    const changed = await syncMembersLog(hs, H, new Map([[alice.pk, 'admin']]));
    expect(changed).toEqual({ founded: false, added: [], removed: [bob.pk], changed: [alice.pk] });
    expect(await hs.getMembers(H)).toEqual(new Map([[holon.pk, 'admin'], [alice.pk, 'admin']]));

    const actors = actorsFromMembersLog(await readMembersLog(hs, H), holon.pk)!;
    expect(actors.genesis).toBe(holon.pk);
    expect(actors.roleAt(alice.pk, Math.floor(Date.now() / 1000) + 5)).toBe('admin');
    await hs.close();
  });

  it('never unseats anyone when pruning is off — an empty roster is not "nobody"', async () => {
    const hs = createHoloSphere({ appName: 'members-noprune-test', privateKey: bytesToHex(holon.sk), store: { adapter: 'memory' } });
    const H = 'h-noprune';
    await syncMembersLog(hs, H, new Map([[alice.pk, 'member'], [bob.pk, 'admin']]));

    const cold = await syncMembersLog(hs, H, new Map(), { prune: false });
    expect(cold).toEqual({ founded: false, added: [], removed: [], changed: [] });
    expect((await hs.getMembers(H)).size).toBe(3);

    // Additions still land without pruning; only removals are held back.
    const carol = testKey();
    const partial = await syncMembersLog(hs, H, new Map([[carol.pk, 'member']]), { prune: false });
    expect(partial).toEqual({ founded: false, added: [carol.pk], removed: [], changed: [] });
    expect((await hs.getMembers(H)).size).toBe(4);
    await hs.close();
  });
});

describe('syncMembersLog and seats another ambassador granted', () => {
  it('prunes only the keys this instance seated; a screen ambassador\'s seat survives the bot\'s refresh', async () => {
    const carol = testKey();
    const hs = createHoloSphere({ appName: 'members-others-test', privateKey: bytesToHex(holon.sk), store: { adapter: 'memory' } });
    const H = 'h-others';
    // The holon key founds and seats alice as an ambassador (a linked dashboard ambassador, say).
    await syncMembersLog(hs, H, new Map([[alice.pk, 'admin'], [bob.pk, 'member']]));
    // Alice, from her screen, approves carol by key.
    await hs.login(bytesToHex(alice.sk));
    await hs.addMember(H, carol.pk, 'member', { at: await nextMembersAt(hs, H) });
    expect((await hs.getMembers(H)).get(carol.pk)).toBe('member');
    // The holon key's roster never heard of carol: its prune leaves her seated,
    // while bob — its own seat, now gone from the roster — is unseated.
    await hs.login(bytesToHex(holon.sk));
    const r = await syncMembersLog(hs, H, new Map([[alice.pk, 'admin']]));
    expect(r.removed).toEqual([bob.pk]);
    const now = await hs.getMembers(H);
    expect(now.get(carol.pk)).toBe('member');
    expect(now.has(bob.pk)).toBe(false);
    // A seat the holon key itself later takes over is its own again.
    await syncMembersLog(hs, H, new Map([[alice.pk, 'admin'], [carol.pk, 'admin']]));
    expect((await syncMembersLog(hs, H, new Map([[alice.pk, 'admin']]))).removed).toEqual([carol.pk]);
  });
});

describe('syncMembersLog founding guard', () => {
  it('refuses an address passed as a holon id — nothing is founded for `<holon>/settings`', async () => {
    const hs = createHoloSphere({ appName: 'members-test', privateKey: bytesToHex(holon.sk), store: { adapter: 'memory' } });
    await expect(syncMembersLog(hs, '-1004318065568/settings', new Map([[alice.pk, 'member']]))).rejects.toThrow(/not a holon id/);
    await expect(syncMembersLog(hs, '', new Map())).rejects.toThrow(/not a holon id/);
    expect(await readMembersLog(hs, '-1004318065568/settings')).toEqual([]);
    await hs.close();
  });
  it('with founding:false an empty log is left alone — no genesis, no ops', async () => {
    const hs = createHoloSphere({ appName: 'members-test', privateKey: bytesToHex(holon.sk), store: { adapter: 'memory' } });
    const r = await syncMembersLog(hs, 'h-unfounded', new Map([[alice.pk, 'member']]), { founding: false });
    expect(r).toEqual({ founded: false, added: [], removed: [], changed: [] });
    expect(await readMembersLog(hs, 'h-unfounded')).toEqual([]);
    await hs.close();
  });
});

describe('seatAuthors', () => {
  const carol = testKey();

  it('follows the fold: the genesis key seats as an owner whatever an ambassador wrote about it', () => {
    const log = [
      membershipOp({ sk: holon.sk, op: 'genesis', created_at: T0 }),
      membershipOp({ sk: holon.sk, op: 'add', pubkey: bob.pk, role: 'admin', created_at: T0 + 10 }),
      membershipOp({ sk: bob.sk, op: 'remove', pubkey: holon.pk, created_at: T0 + 20 }), // cannot silence the founder
      membershipOp({ sk: holon.sk, op: 'remove', pubkey: bob.pk, created_at: T0 + 30 }), // so this removal counts
      membershipOp({ sk: bob.sk, op: 'add', pubkey: carol.pk, role: 'admin', created_at: T0 + 40 }), // and this seat does not
      membershipOp({ sk: holon.sk, op: 'add', pubkey: alice.pk, role: 'member', created_at: T0 + 50 }),
    ];
    const seated = seatAuthors(shuffled(log));
    expect([...seated.keys()]).toEqual([alice.pk]);
    expect(seated.get(alice.pk)).toBe(holon.pk);
    // The timeline reads the same roster.
    const actors = actorsFromMembersLog(log, holon.pk)!;
    expect(actors.isAcceptedAt(bob.pk, T0 + 60)).toBe(false);
    expect(actors.isAcceptedAt(carol.pk, T0 + 60)).toBe(false);
    expect(actors.isAcceptedAt(alice.pk, T0 + 60)).toBe(true);
  });

  it('nobody removes the founder but the founder', () => {
    const log = [
      membershipOp({ sk: holon.sk, op: 'genesis', created_at: T0 }),
      membershipOp({ sk: holon.sk, op: 'add', pubkey: bob.pk, role: 'admin', created_at: T0 + 10 }),
      membershipOp({ sk: bob.sk, op: 'remove', pubkey: holon.pk, created_at: T0 + 20 }),
    ];
    const tl = actorsFromMembersLog(log, holon.pk)!;
    expect(tl.roleAt(holon.pk, T0 + 30)).toBe('admin');
    expect(seatAuthors(log).get(bob.pk)).toBe(holon.pk);
  });
});

describe('the chained log', () => {
  const carol = testKey();
  const ALL = ['_members', 'settings', 'genes', 'federation'];

  it('a removal that looked through the log voids what the removed key dates before it and it never saw', () => {
    const genesis = membershipOp({ sk: holon.sk, op: 'genesis', created_at: T0 });
    const addBob = membershipOp({ sk: holon.sk, op: 'add', pubkey: bob.pk, role: 'admin', created_at: T0 + 10, prev: [genesis.id] });
    const addAlice = membershipOp({ sk: bob.sk, op: 'add', pubkey: alice.pk, role: 'member', created_at: T0 + 20, prev: [addBob.id] });
    const seenRecord = 'a'.repeat(64);
    const removeBob = membershipOp({ sk: holon.sk, op: 'remove', pubkey: bob.pk, created_at: T0 + 100, prev: [addAlice.id, seenRecord], seen: ALL });
    // Signed long after the removal, dated before it.
    const puppet = membershipOp({ sk: bob.sk, op: 'add', pubkey: carol.pk, role: 'admin', created_at: T0 + 50, prev: [addBob.id] });
    const log = shuffled([genesis, addBob, addAlice, removeBob, puppet]);

    const actors = actorsFromMembersLog(log, holon.pk)!;
    expect(actors.isAcceptedAt(carol.pk, T0 + 60)).toBe(false);
    expect(actors.isAcceptedAt(carol.pk, T0 + 200)).toBe(false);
    expect(actors.isAcceptedAt(alice.pk, T0 + 200)).toBe(true);        // what the removal saw stands
    expect(actors.isAcceptedAt(bob.pk, T0 + 50)).toBe(true);           // and the removed key's own past
    expect([...seatAuthors(log).keys()]).toEqual([alice.pk]);
    // Admin-only records: only the one the removal named counts.
    expect(actors.voids!(bob.pk, T0 + 50, 'b'.repeat(64), 'settings')).toBe(true);
    expect(actors.voids!(bob.pk, T0 + 50, seenRecord, 'settings')).toBe(false);
    expect(actors.voids!(bob.pk, T0 + 150, 'b'.repeat(64), 'settings')).toBe(false);
  });
});

describe('seatMembers (a link code seating an account)', () => {
  it('adds only, keeps roles, and never founds an unfounded holon', async () => {
    const hs = createHoloSphere({ appName: 'members-seat-test', privateKey: bytesToHex(holon.sk), store: { adapter: 'memory' } });
    // Unfounded: no genesis is planted, nothing seated.
    expect(await seatMembers(hs, 'h-unfounded', [alice.pk])).toEqual([]);
    expect((await hs.getMembers('h-unfounded')).size).toBe(0);
    expect(await isAmbassadorOf(hs, 'h-unfounded')).toBe(false);

    const H = 'h-seat';
    await syncMembersLog(hs, H, new Map([[bob.pk, 'admin']]));
    expect(await isAmbassadorOf(hs, H)).toBe(true);
    expect(await seatMembers(hs, H, [alice.pk, bob.pk])).toEqual([alice.pk, bob.pk]);
    // bob stays an admin: seating is never a demotion
    expect(await hs.getMembers(H)).toEqual(new Map([[holon.pk, 'admin'], [bob.pk, 'admin'], [alice.pk, 'member']]));
    await hs.close();
  });
});
