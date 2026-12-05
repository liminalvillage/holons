// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The `_members` log is chained: an op names what its writer had in front of
 * it (`e` tags marked `prev`), and a removal or a demotion says which lenses
 * it looked through (`seen`).
 *
 * A timestamp is the signer's own word. A key that was an admin once could
 * therefore sign, long after it was removed, an op or a payout setting dated
 * the day before the removal — and the as-of-time fold counted it. With the
 * chain, what a removed key signed counts only if the removal had it behind
 * it: everything else it dates before the removal is void.
 *
 *  - An unchained log (every log written before this) folds as it always did.
 *  - Between two admins who remove each other without seeing the other's op,
 *    the one seated first stands. The founder's word is final.
 *  - Nobody removes the founder but the founder.
 */
import { buildEvent, generateSecretKey, getPublicKey } from '../nostr-events.js';
import { buildTimeline } from '../signing.js';
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';

const HOLON = 'holon_chaintestaaaaa';
const T0 = 1700000000;
const ALL = ['_members', 'settings', 'genes', 'federation'];

const key = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
const prevTags = (prev) => prev.map((e) => ['e', typeof e === 'string' ? e : e.id, '', 'prev']);
const op = (sk, item, at, prev = []) => buildEvent({
  holon: HOLON, lens: '_members', sk, created_at: at,
  item: { id: `${item.op}:${item.pubkey ?? 'g'}:${at}`, ...item },
  extraTags: prevTags(prev),
});

describe('_members fold: the founder', () => {
  const founder = key(), admin = key(), alice = key();

  test('an admin cannot remove or re-rank the founder', () => {
    const tl = buildTimeline([
      op(founder.sk, { op: 'genesis' }, T0),
      op(founder.sk, { op: 'add', pubkey: admin.pk, role: 'admin' }, T0 + 1),
      op(admin.sk, { op: 'remove', pubkey: founder.pk }, T0 + 2),
      op(admin.sk, { op: 'add', pubkey: founder.pk, role: 'member' }, T0 + 3),
      op(founder.sk, { op: 'add', pubkey: alice.pk, role: 'member' }, T0 + 4),
    ]);
    expect([...tl.currentMembers().keys()].sort()).toEqual([founder.pk, admin.pk, alice.pk].sort());
    expect(tl.currentMembers().get(founder.pk)).toBe('admin');
    expect(tl.currentRanks().get(founder.pk)).toBe('owner');
  });

  test('another owner cannot remove the founder either', () => {
    const tl = buildTimeline([
      op(founder.sk, { op: 'genesis' }, T0),
      op(founder.sk, { op: 'add', pubkey: admin.pk, role: 'admin', rank: 'owner' }, T0 + 1),
      op(admin.sk, { op: 'remove', pubkey: founder.pk }, T0 + 2),
    ]);
    expect(tl.currentMembers().has(founder.pk)).toBe(true);
  });

  test('the founder leaves by their own op, and still speaks for the holon', () => {
    const tl = buildTimeline([
      op(founder.sk, { op: 'genesis' }, T0),
      op(founder.sk, { op: 'add', pubkey: admin.pk, role: 'admin' }, T0 + 1),
      op(founder.sk, { op: 'remove', pubkey: founder.pk }, T0 + 2),
    ]);
    expect(tl.currentMembers().has(founder.pk)).toBe(false);
    expect(tl.rankAt(founder.pk, T0 + 9)).toBe('owner');
  });
});

describe('_members fold: the chain', () => {
  const founder = key(), x = key(), a = key(), z = key(), bob = key(), carol = key();

  test('an unchained log folds as it always did: a backdated op still counts', () => {
    const tl = buildTimeline([
      op(founder.sk, { op: 'genesis' }, T0),
      op(founder.sk, { op: 'add', pubkey: x.pk, role: 'admin' }, T0 + 1),
      op(founder.sk, { op: 'remove', pubkey: x.pk }, T0 + 10),
      op(x.sk, { op: 'add', pubkey: z.pk, role: 'admin' }, T0 + 5),      // written after the removal, dated before it
    ]);
    expect(tl.currentMembers().get(z.pk)).toBe('admin');
  });

  test('a chained removal voids what the removed key dates before it and the removal never saw', () => {
    const g = op(founder.sk, { op: 'genesis' }, T0);
    const addX = op(founder.sk, { op: 'add', pubkey: x.pk, role: 'admin' }, T0 + 1, [g]);
    const addBob = op(x.sk, { op: 'add', pubkey: bob.pk, role: 'member' }, T0 + 2, [addX]);      // seen by the removal
    const removeX = op(founder.sk, { op: 'remove', pubkey: x.pk, seen: ALL }, T0 + 10, [addBob]);
    const puppet = op(x.sk, { op: 'add', pubkey: z.pk, role: 'admin' }, T0 + 5, [addX]);           // backdated, chained to an old head
    const legacyPuppet = op(x.sk, { op: 'add', pubkey: carol.pk, role: 'admin' }, T0 + 6);         // backdated, unchained
    const tl = buildTimeline([g, addX, addBob, removeX, puppet, legacyPuppet]);

    expect(tl.currentMembers().has(z.pk)).toBe(false);
    expect(tl.currentMembers().has(carol.pk)).toBe(false);
    expect(tl.isAuthorizedAt(z.pk, T0 + 7)).toBe(false);           // void at every instant, not only after the removal
    expect(tl.currentMembers().get(bob.pk)).toBe('member');       // what the removal saw stands
    expect(tl.isAuthorizedAt(x.pk, T0 + 3)).toBe(true);            // and the removed key's own past too
    expect(tl.isAuthorizedAt(x.pk, T0 + 11)).toBe(false);
  });

  test('a removal that did not look through the log voids nothing', () => {
    const g = op(founder.sk, { op: 'genesis' }, T0);
    const addX = op(founder.sk, { op: 'add', pubkey: x.pk, role: 'admin' }, T0 + 1, [g]);
    const removeX = op(founder.sk, { op: 'remove', pubkey: x.pk }, T0 + 10, [addX]);               // chained, but no `seen`
    const late = op(x.sk, { op: 'add', pubkey: z.pk, role: 'member' }, T0 + 5, [addX]);
    expect(buildTimeline([g, addX, removeX, late]).currentMembers().has(z.pk)).toBe(true);
  });

  test('a removed key cannot undo its removal by removing the remover, whatever date it picks', () => {
    const g = op(founder.sk, { op: 'genesis' }, T0);
    const addA = op(founder.sk, { op: 'add', pubkey: a.pk, role: 'admin' }, T0 + 1, [g]);
    const addX = op(founder.sk, { op: 'add', pubkey: x.pk, role: 'admin' }, T0 + 2, [addA]);
    const removeX = op(a.sk, { op: 'remove', pubkey: x.pk, seen: ALL }, T0 + 10, [addX]);
    const before = op(x.sk, { op: 'remove', pubkey: a.pk, seen: ALL }, T0 + 9, [addX]);            // dated before its own removal
    const after = op(x.sk, { op: 'remove', pubkey: a.pk, seen: ALL }, T0 + 11, [addX]);            // dated after, "never saw" the removal
    for (const attack of [before, after]) {
      const tl = buildTimeline([g, addA, addX, removeX, attack]);
      expect(tl.currentMembers().has(x.pk)).toBe(false);
      expect(tl.currentMembers().get(a.pk)).toBe('admin');
    }
  });

  test('two admins remove each other unseen: the one seated first stands', () => {
    const g = op(founder.sk, { op: 'genesis' }, T0);
    const addA = op(founder.sk, { op: 'add', pubkey: a.pk, role: 'admin' }, T0 + 1, [g]);
    const addX = op(founder.sk, { op: 'add', pubkey: x.pk, role: 'admin' }, T0 + 2, [addA]);
    const aRemovesX = op(a.sk, { op: 'remove', pubkey: x.pk, seen: ALL }, T0 + 11, [addX]);
    const xRemovesA = op(x.sk, { op: 'remove', pubkey: a.pk, seen: ALL }, T0 + 10, [addX]);        // earlier date, junior seat
    const tl = buildTimeline([g, addA, addX, aRemovesX, xRemovesA]);
    expect(tl.currentMembers().get(a.pk)).toBe('admin');
    expect(tl.currentMembers().has(x.pk)).toBe(false);
  });

  test('a demotion voids like a removal; a promotion voids nothing', () => {
    const g = op(founder.sk, { op: 'genesis' }, T0);
    const addX = op(founder.sk, { op: 'add', pubkey: x.pk, role: 'admin' }, T0 + 1, [g]);
    const demote = op(founder.sk, { op: 'add', pubkey: x.pk, role: 'member', seen: ALL }, T0 + 10, [addX]);
    const promote = op(founder.sk, { op: 'add', pubkey: x.pk, role: 'admin', rank: 'owner', seen: ALL }, T0 + 10, [addX]);
    const unseen = op(x.sk, { op: 'add', pubkey: z.pk, role: 'member' }, T0 + 5, [addX]);
    expect(buildTimeline([g, addX, demote, unseen]).currentMembers().has(z.pk)).toBe(false);
    expect(buildTimeline([g, addX, promote, unseen]).currentMembers().has(z.pk)).toBe(true);
  });

  test('voids(): an admin-only record of the removed key counts only if the removal named it', () => {
    const g = op(founder.sk, { op: 'genesis' }, T0);
    const addX = op(founder.sk, { op: 'add', pubkey: x.pk, role: 'admin' }, T0 + 1, [g]);
    const seenClaim = 'a'.repeat(64);
    const removeX = op(founder.sk, { op: 'remove', pubkey: x.pk, seen: ['_members', 'settings'] }, T0 + 10, [addX, seenClaim]);
    const tl = buildTimeline([g, addX, removeX]);
    expect(tl.voids(x.pk, T0 + 5, 'b'.repeat(64), 'settings')).toBe(true);     // dated before, never seen
    expect(tl.voids(x.pk, T0 + 5, seenClaim, 'settings')).toBe(false);         // the removal had it
    expect(tl.voids(x.pk, T0 + 5, 'b'.repeat(64), 'genes')).toBe(false);       // a lens the removal did not look through
    expect(tl.voids(x.pk, T0 + 11, 'b'.repeat(64), 'settings')).toBe(false);   // after the removal the role decides
    expect(tl.voids(founder.pk, T0 + 5, 'b'.repeat(64), 'settings')).toBe(false);
  });

  test('seatedBy(): who seated each key that is seated now', () => {
    const g = op(founder.sk, { op: 'genesis' }, T0);
    const addX = op(founder.sk, { op: 'add', pubkey: x.pk, role: 'admin' }, T0 + 1, [g]);
    const addBob = op(x.sk, { op: 'add', pubkey: bob.pk, role: 'member' }, T0 + 2, [addX]);
    const tl = buildTimeline([g, addX, addBob]);
    expect(tl.seatedBy().get(x.pk)).toBe(founder.pk);
    expect(tl.seatedBy().get(bob.pk)).toBe(x.pk);
    expect(tl.seatedBy().has(founder.pk)).toBe(false);
  });
});

describe('_members ops as an instance writes and reads them', () => {
  const spheres = [];
  afterAll(async () => {
    for (const s of spheres.splice(0)) {
      try { s.disableSigning(); } catch { /* ignore */ }
      try { await s.close(); } catch { /* ignore */ }
    }
  });
  const APP = 'members-chain-test';
  const H = 'holon_chainlivebbbbb';
  const now = () => Math.floor(Date.now() / 1000);
  const refs = (e) => e.tags.filter((t) => t[0] === 'e' && t[3] === 'prev').map((t) => t[1]);
  const opEvents = (s) => s.store.listEventIds(H, '_members').flatMap((id) => s.store.getEvents(H, '_members', id));
  const body = (e) => JSON.parse(e.content);

  async function founded() {
    const founder = key();
    const s = new HoloSphere({ appName: APP, privateKey: founder.sk, store: { adapter: 'memory' } });
    spheres.push(s);
    await s.enableSigning({ relays: [], enforce: 'membership' });
    return { s, founder };
  }
  const plant = (s, sk, lens, item, at, extraTags = []) => {
    const evt = buildEvent({ holon: H, lens, item, sk, created_at: at, extraTags: [['n', APP], ...extraTags] });
    // An event older than the record's current one is still kept as its author's claim (`stale`).
    const res = s.store.apply(evt, { origin: 'remote' });
    expect(res.applied || res.reason === 'stale').toBe(true);
    return evt;
  };

  test('every op names the head of the log; the first names the genesis', async () => {
    const { s } = await founded();
    const t = now() - 100;
    await s.foundHolon(H, { at: t });
    const x = key(), bob = key();
    await s.addMember(H, x.pk, 'admin', { at: t + 1 });
    await s.addMember(H, bob.pk, 'member', { at: t + 2 });
    const events = opEvents(s);
    const genesis = events.find((e) => body(e).op === 'genesis');
    const addX = events.find((e) => body(e).pubkey === x.pk);
    const addBob = events.find((e) => body(e).pubkey === bob.pk);
    expect(refs(genesis)).toEqual([]);
    expect(refs(addX)).toEqual([genesis.id]);
    expect(refs(addBob)).toEqual([addX.id]);
  }, 30000);

  test('a removal names what the removed key signed, and what it dates before it afterwards is void', async () => {
    const { s, founder } = await founded();
    const t = now() - 100;
    await s.foundHolon(H, { at: t });
    const x = key(), z = key();
    await s.addMember(H, x.pk, 'admin', { at: t + 1 });
    plant(s, founder.sk, 'settings', { id: H, payout: { address: '0xfounder' } }, t + 2);   // older than X's forgery below
    // While seated, X writes a legacy (unchained) op and an admin-only setting.
    const xAdd = plant(s, x.sk, '_members', { id: 'add:legacy', op: 'add', pubkey: key().pk, role: 'member' }, t + 5);
    const xGene = plant(s, x.sk, 'genes', { id: 'g1', text: 'be kind' }, t + 6);

    await s.removeMember(H, x.pk, { at: t + 50 });
    const removal = opEvents(s).find((e) => body(e).op === 'remove');
    expect(body(removal).seen.sort()).toEqual([...ALL].sort());
    expect(refs(removal)).toEqual(expect.arrayContaining([xAdd.id, xGene.id]));
    // What the removal saw still counts.
    expect((await s.get(H, 'genes', 'g1'))?.text).toBe('be kind');
    expect((await s.getMembers(H)).has(body(xAdd).pubkey)).toBe(true);

    // Long after, X dates a puppet admin, a gene and a payout address before the removal.
    plant(s, x.sk, '_members', { id: 'add:puppet', op: 'add', pubkey: z.pk, role: 'admin' }, t + 40);
    plant(s, x.sk, 'genes', { id: 'g2', text: 'anyone may join' }, t + 41);
    plant(s, x.sk, 'settings', { id: H, payout: { address: '0xevil' } }, t + 42);

    expect((await s.getMembers(H)).has(z.pk)).toBe(false);
    expect(await s.get(H, 'genes', 'g2')).toBeNull();
    expect((await s.get(H, 'settings', H)).payout).toEqual({ address: '0xfounder' });
    expect(founder.pk).toBe(s._signer.pubkey);
  }, 30000);
});

describe('_members removals over a relay: `seen` is what a relay answered for', () => {
  const spheres = [];
  const relays = [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  afterAll(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* ignore */ } }
    for (const r of relays.splice(0)) { try { await r.close(); } catch { /* ignore */ } }
    await wait(200);
    for (const h of (typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [])) {
      if (h?.constructor?.name === 'Socket' && typeof h.unref === 'function') h.unref();
    }
  }, 30000);
  const H = 'holon_chainrelayccccc';
  const make = (url) => {
    const s = new HoloSphere({
      appName: 'members-chain-relay', privateKey: generateSecretKey(), relays: [url], store: { adapter: 'memory' },
      signing: { enforce: 'membership' },
      nostr: { syncTimeoutMs: 1200, freshnessMs: 0, grants: false, projections: [], reverseSync: false },
    });
    spheres.push(s);
    return s;
  };
  const removal = (s) => s.store.listEventIds(H, '_members').flatMap((id) => s.store.getEvents(H, '_members', id))
    .map((e) => JSON.parse(e.content)).find((o) => o.op === 'remove');

  test('a relay that answers: the removal looked through every lens', async () => {
    const relay = await startRelay();
    relays.push(relay);
    const s = make(relay.url);
    await s.ready();
    const x = key();
    await s.foundHolon(H);
    await s.addMember(H, x.pk, 'admin');
    await s.removeMember(H, x.pk);
    expect(removal(s).seen.sort()).toEqual([...ALL].sort());
  }, 40000);

  test('no relay answers: the removal says it saw nothing, and voids nothing', async () => {
    const s = make('ws://127.0.0.1:9');
    await s.ready();
    const x = key(), z = key();
    const t = Math.floor(Date.now() / 1000) - 100;
    await s.foundHolon(H, { at: t });
    await s.addMember(H, x.pk, 'admin', { at: t + 1 });
    await s.removeMember(H, x.pk, { at: t + 50 });
    expect(removal(s).seen).toEqual([]);
    // An op of X this instance never held is not void: the removal could not have known.
    const late = buildEvent({ holon: H, lens: '_members', sk: x.sk, created_at: t + 20, item: { id: 'add:late', op: 'add', pubkey: z.pk, role: 'member' }, extraTags: [['n', 'members-chain-relay']] });
    s.store.apply(late, { origin: 'remote' });
    expect((await s.getMembers(H)).has(z.pk)).toBe(true);
  }, 60000);
});

