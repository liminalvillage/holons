// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The genesis rule (genesis.js, GENESIS.md) on an OPEN relay — one that
 * takes any signed event, like a public one. A stranger publishes a
 * backdated `_members` genesis for an existing holon (plus an `add` seating
 * a friend as ambassador and a backdated `settings.holonPubkey`): in no case
 * may a reader's fold make them the founder.
 *
 *   certified  a self-certifying id names its founder: ignored by everyone.
 *   personal   a pubkey holon is its own key: ignored by everyone.
 *   telegram   a Telegram id with the deployment's bot keys: ignored by everyone.
 *   open       a legacy id: ignored by every reader that folded the holon
 *              before the attack (the pin), reported once; a reader that
 *              first sees it AFTER the attack is the documented residual.
 */
import { WebSocket } from 'ws';
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { holonAnchor, membersTimeline, rawMembersEvents } from '../authority.js';
import { buildEvent, generateSecretKey, getPublicKey } from '../nostr-events.js';
import {
  admitGenesis, certifiedHolonId, certifies, chooseFounder, founderFixedById, holonIdClass,
  isCertifiedHolonId, mayFound, mintHolonId,
} from '../genesis.js';
import { mayFound as capMayFound } from '../capabilities.js';

const APP = 'genesis-rule-test';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);
const key = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
let seq = 0;
const membersOp = (sk, item, at, holon) =>
  buildEvent({ holon, lens: '_members', item: { id: item.op === 'genesis' ? 'genesis' : `${item.op}:${item.pubkey}:${at}:${seq++}`, ...item }, sk, created_at: at, extraTags: [['n', APP]] });

describe('genesis rule: ids', () => {
  const a = key(), b = key();

  test('a minted id commits to its founder and nobody else', () => {
    const id = mintHolonId(a.pk);
    expect(isCertifiedHolonId(id)).toBe(true);
    expect(id).toHaveLength(36);
    expect(certifies(id, a.pk)).toBe(true);
    expect(certifies(id, b.pk)).toBe(false);
    expect(certifies(id, a.pk.toUpperCase())).toBe(true);
    expect(certifiedHolonId(a.pk, id.slice(6, 14))).toBe(id);
    expect(mintHolonId(a.pk)).not.toBe(id);
    // A legacy 16-symbol id is not certified, whatever it looks like.
    expect(isCertifiedHolonId('holon_aaaaaaaaaaaaaaaa')).toBe(false);
    expect(certifies('holon_aaaaaaaaaaaaaaaa', a.pk)).toBe(false);
    // Tampering with one symbol breaks the commitment.
    const flipped = id.slice(0, -1) + (id.endsWith('a') ? 'b' : 'a');
    expect(certifies(flipped, a.pk)).toBe(false);
    expect(() => certifiedHolonId('nope', 'aaaaaaaa')).toThrow();
    expect(() => certifiedHolonId(a.pk, 'short')).toThrow();
  });

  test('classes, and who may found each', () => {
    const cert = mintHolonId(a.pk);
    expect(holonIdClass(a.pk)).toBe('personal');
    expect(holonIdClass(cert)).toBe('certified');
    expect(holonIdClass('-1001234567890')).toBe('telegram');
    expect(holonIdClass('235114395')).toBe('telegram');
    expect(holonIdClass('holon_aaaaaaaaaaaaaaaa')).toBe('open');
    expect(holonIdClass('liminal')).toBe('open');

    expect(mayFound(a.pk, a.pk)).toBe(true);
    expect(mayFound(a.pk, b.pk)).toBe(false);
    expect(mayFound(cert, a.pk)).toBe(true);
    expect(mayFound(cert, b.pk)).toBe(false);
    expect(mayFound('-100', b.pk)).toBe(true); // no authorities: open
    expect(mayFound('-100', b.pk, { authorities: [a.pk] })).toBe(false);
    expect(mayFound('-100', a.pk, { authorities: [a.pk.toUpperCase()] })).toBe(true);
    expect(mayFound('liminal', b.pk, { authorities: [a.pk] })).toBe(true);
    expect(mayFound('liminal', 'not-a-key')).toBe(false);
    // The capability table re-exports the same rule.
    expect(capMayFound).toBe(mayFound);

    expect(founderFixedById(cert)).toBe(true);
    expect(founderFixedById(a.pk)).toBe(true);
    expect(founderFixedById('-100', { authorities: [a.pk] })).toBe(true);
    expect(founderFixedById('-100', { authorities: [a.pk, b.pk] })).toBe(false);
    expect(founderFixedById('liminal')).toBe(false);
  });

  test('chooseFounder: the id first, then the pin, then the earliest', () => {
    const H = 'legacy-holon';
    const g = (k, at) => membersOp(k.sk, { op: 'genesis', role: 'admin' }, at, H);
    const legit = g(a, 2000), early = g(b, 1000);
    // No pin yet: the earliest, and the reader is told to pin it.
    expect(chooseFounder(H, [legit, early])).toMatchObject({ founder: b.pk, pin: true, conflicts: [] });
    // Pinned on a: an earlier-dated genesis by b is a conflict, not the founder.
    expect(chooseFounder(H, [legit, early], { pinned: a.pk })).toMatchObject({ founder: a.pk, pin: false, conflicts: [b.pk] });
    // prefer / preferOnly (the tenant relay's bootstrap keys).
    expect(chooseFounder(H, [legit, early], { prefer: [a.pk] }).founder).toBe(a.pk);
    expect(chooseFounder(H, [early], { prefer: [a.pk], preferOnly: true }).founder).toBeNull();
    // A certified id: the pin and the dates are irrelevant.
    const C = mintHolonId(a.pk);
    const cl = membersOp(a.sk, { op: 'genesis', role: 'admin' }, 2000, C);
    const ce = membersOp(b.sk, { op: 'genesis', role: 'admin' }, 1000, C);
    expect(chooseFounder(C, [cl, ce], { pinned: b.pk })).toMatchObject({ founder: a.pk, pin: false, refused: [b.pk] });
    expect(chooseFounder(C, [ce]).founder).toBeNull();
    // admitGenesis keeps every op and only the founder's genesis.
    const add = membersOp(b.sk, { op: 'add', pubkey: b.pk, role: 'admin' }, 1001, C);
    expect(admitGenesis([cl, ce, add], a.pk)).toEqual([cl, add]);
    expect(admitGenesis([cl, ce, add], null)).toEqual([add]);
  });
});

describe('genesis rule: a backdated genesis on an open relay', () => {
  let relay;
  const spheres = [];
  const sockets = [];
  const make = (sk, extra = {}) => {
    const s = new HoloSphere({
      appName: APP, privateKey: sk, relays: [relay.url],
      store: { adapter: 'memory' }, nostr: { syncTimeoutMs: 3000, freshnessMs: 0, grants: false },
      signing: { enforce: 'membership' },
      ...extra,
    });
    spheres.push(s);
    return s;
  };
  /** Publish raw events straight to the relay, the way any stranger can. */
  async function publish(events) {
    const ws = new WebSocket(relay.url);
    sockets.push(ws);
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
    const acks = new Map();
    ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m[0] === 'OK') acks.set(m[1], m[2]); });
    for (const e of events) ws.send(JSON.stringify(['EVENT', e]));
    const end = Date.now() + 5000;
    while (Date.now() < end && events.some((e) => !acks.has(e.id))) await wait(20);
    ws.close();
    for (const e of events) expect(acks.get(e.id)).toBe(true);
  }
  /** The stranger's attack: a genesis dated a year back, seating an accomplice as ambassador, and a backdated holonPubkey. */
  async function attack(H, attacker, accomplice, readers = []) {
    const past = nowSec() - 365 * 86400;
    const events = [
      membersOp(attacker.sk, { op: 'genesis', role: 'admin' }, past, H),
      membersOp(attacker.sk, { op: 'add', pubkey: accomplice.pk, role: 'admin' }, past + 1, H),
      buildEvent({ holon: H, lens: 'settings', item: { id: H, holonPubkey: attacker.pk, name: 'Mine now' }, sk: attacker.sk, created_at: past, extraTags: [['n', APP]] }),
      buildEvent({ holon: H, lens: 'tasks', item: { id: 'forged', title: 'forged' }, sk: attacker.sk, created_at: past + 2, extraTags: [['n', APP]] }),
    ];
    await publish(events);
    // A warm reader's catch-up asks only for what is newer than its cursor,
    // so a backdated event reaches it by a live subscription or another
    // relay: hand it over directly, as those would.
    for (const r of readers) for (const e of events) r.store.apply(e);
  }
  /** What a reader folds for H, after pulling `_members`. */
  async function readerView(reader, H) {
    const members = await reader.getMembers(H);
    const tasks = (await reader.getAll(H, 'tasks')).map((t) => t.id).sort();
    return { genesis: membersTimeline(reader.store, H).genesisPub, anchor: holonAnchor(reader.store, H), members, tasks };
  }

  beforeAll(async () => { relay = await startRelay(); });
  afterAll(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* ignore */ } }
    for (const ws of sockets.splice(0)) { try { ws.terminate(); } catch { /* ignore */ } }
    try { await relay.close(); } catch { /* ignore */ }
    await wait(200);
    for (const h of (typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [])) {
      if (h?.constructor?.name === 'Socket' && typeof h.unref === 'function') h.unref();
    }
  }, 30000);

  test('a self-certifying holon: no reader, warm or cold, takes the stranger as founder', async () => {
    const founder = key(), member = key(), attacker = key(), accomplice = key();
    const H = mintHolonId(founder.pk);
    const fs = make(founder.sk);
    await fs.ready();
    await fs.foundHolon(H);
    await fs.addMember(H, member.pk, 'member', { at: nowSec() + 1 });
    await fs.put(H, 'tasks', { id: 'real', title: 'real' });
    await attack(H, attacker, accomplice);

    // The stranger cannot found it through the API either.
    const as = make(attacker.sk);
    await as.ready();
    await expect(as.foundHolon(H)).rejects.toThrow(/may not found/);

    const reader = make(key().sk);
    await reader.ready();
    const view = await readerView(reader, H);
    expect(view.genesis).toBe(founder.pk);
    expect(view.anchor).toBe(founder.pk);
    expect([...view.members.keys()].sort()).toEqual([founder.pk, member.pk].sort());
    expect(view.members.has(attacker.pk)).toBe(false);
    expect(view.members.has(accomplice.pk)).toBe(false);
    expect(view.tasks).toEqual(['real']);
    // The forged genesis did reach this reader — it is simply not admitted.
    expect(rawMembersEvents(reader.store, H).some((e) => e.pubkey === attacker.pk)).toBe(true);
  }, 30000);

  test('a personal holon: only its own key founds it, and only it is the anchor', async () => {
    const person = key(), attacker = key(), accomplice = key();
    const H = person.pk;
    const ps = make(person.sk);
    await ps.ready();
    await ps.put(H, 'tasks', { id: 'mine', title: 'mine' });
    await attack(H, attacker, accomplice);

    const reader = make(key().sk);
    await reader.ready();
    const view = await readerView(reader, H);
    expect(view.genesis).toBeNull();
    expect(view.anchor).toBe(person.pk);
    expect(view.members.has(attacker.pk)).toBe(false);
    expect(view.members.has(accomplice.pk)).toBe(false);
    // Once the person founds their own log, that is the one every reader folds.
    await ps.foundHolon(H);
    const after = await readerView(reader, H);
    expect(after.genesis).toBe(person.pk);
    expect(after.members.has(accomplice.pk)).toBe(false);
  }, 30000);

  test('a Telegram-born holon: with the bot keys named, the stranger is refused by every reader', async () => {
    const bot = key(), member = key(), attacker = key(), accomplice = key();
    const H = '-1009876543210';
    const genesis = { authorities: [bot.pk] };
    const bs = make(bot.sk, { genesis });
    await bs.ready();
    await bs.foundHolon(H);
    await bs.addMember(H, member.pk, 'member', { at: nowSec() + 1 });
    await bs.put(H, 'settings', { id: H, holonPubkey: bot.pk, name: 'Group' });
    await bs.put(H, 'tasks', { id: 'real', title: 'real' });
    await attack(H, attacker, accomplice);

    const reader = make(key().sk, { genesis });
    await reader.ready();
    const view = await readerView(reader, H);
    expect(view.genesis).toBe(bot.pk);
    expect(view.anchor).toBe(bot.pk);
    expect([...view.members.keys()].sort()).toEqual([bot.pk, member.pk].sort());
    expect(view.tasks).toEqual(['real']);
    // The bot reads its own founding even when the list forgot it.
    const forgetful = make(bot.sk, { genesis: { authorities: [member.pk] } });
    await forgetful.ready();
    expect((await readerView(forgetful, H)).genesis).toBe(bot.pk);
  }, 30000);

  test('a legacy id: a fold before the reader pulled the log never pins (no TOFU on a partial view)', async () => {
    const founder = key(), attacker = key(), accomplice = key();
    const H = 'holon_legacyrace2345';
    const fs = make(founder.sk);
    await fs.ready();
    await fs.foundHolon(H);
    await fs.put(H, 'tasks', { id: 'real', title: 'real' });

    // A stranger's genesis dated NOW (not even backdated) reaches a reader
    // first — by a live subscription, another relay, or a page of a backfill
    // still walking back — and something folds the holon before the pull of
    // its `_members` log finished.
    const reader = make(key().sk);
    await reader.ready();
    const g = membersOp(attacker.sk, { op: 'genesis', role: 'admin' }, nowSec() + 5, H);
    const add = membersOp(attacker.sk, { op: 'add', pubkey: accomplice.pk, role: 'admin' }, nowSec() + 6, H);
    await publish([g, add]);
    reader.store.apply(g);
    reader.store.apply(add);
    membersTimeline(reader.store, H);
    expect(reader.store.getGenesisPin(H)).toBeNull();

    // Once the log is pulled, the earliest founder is the one pinned.
    const view = await readerView(reader, H);
    expect(view.genesis).toBe(founder.pk);
    expect(view.members.has(accomplice.pk)).toBe(false);
    expect(reader.store.getGenesisPin(H)).toBe(founder.pk);
  }, 30000);

  test('a legacy id: a pull no relay answered is not a complete view, and never pins', async () => {
    const attacker = key();
    const H = 'holon_legacydead2345';
    // The only relay is unreachable: the pull of `_members` comes back empty
    // because nothing answered, not because the log is empty.
    const reader = new HoloSphere({
      appName: APP, privateKey: key().sk, relays: ['ws://127.0.0.1:9'],
      store: { adapter: 'memory' },
      nostr: { syncTimeoutMs: 400, freshnessMs: 0, grants: false, projections: [], reverseSync: false },
    });
    spheres.push(reader);
    await reader.ready();
    // A stranger's genesis reaches the reader some other way meanwhile.
    reader.store.apply(membersOp(attacker.sk, { op: 'genesis', role: 'admin' }, nowSec() - 5, H));
    await reader.getMembers(H);                    // pulls `_members` (nobody answers) and folds
    expect(reader.store.genesisPolicy.mayPin(H)).toBe(false);
    expect(reader.store.getGenesisPin(H)).toBeNull();
  }, 30000);

  test('a legacy id: a pull a relay answered in full is a complete view', async () => {
    const founder = key();
    const H = 'holon_legacyfull2345';
    const fs = make(founder.sk);
    await fs.ready();
    await fs.foundHolon(H);
    const reader = make(key().sk);
    await reader.ready();
    await reader.getMembers(H);
    expect(reader.store.genesisPolicy.mayPin(H)).toBe(true);
    expect(reader.store.getGenesisPin(H)).toBe(founder.pk);
  }, 30000);

  test('a legacy id: a reader that folded it first keeps its founder, and hears of the attempt once', async () => {
    const founder = key(), member = key(), attacker = key(), accomplice = key();
    const H = 'holon_legacyopen2345';
    const fs = make(founder.sk);
    await fs.ready();
    await fs.foundHolon(H);
    await fs.addMember(H, member.pk, 'member', { at: nowSec() + 1 });
    await fs.put(H, 'tasks', { id: 'real', title: 'real' });

    const conflicts = [];
    const reader = make(key().sk, { genesis: { onConflict: (r) => conflicts.push(r) } });
    await reader.ready();
    expect((await readerView(reader, H)).genesis).toBe(founder.pk);
    expect(reader.store.getGenesisPin(H)).toBe(founder.pk);

    await attack(H, attacker, accomplice, [reader]);
    expect(rawMembersEvents(reader.store, H).some((e) => e.pubkey === attacker.pk)).toBe(true);
    const view = await readerView(reader, H);
    expect(view.genesis).toBe(founder.pk);
    expect(view.members.has(accomplice.pk)).toBe(false);
    expect(view.tasks).toEqual(['real']);
    await readerView(reader, H);
    expect(conflicts).toEqual([{ holon: H, founder: founder.pk, ignored: [attacker.pk] }]);
    // The founder's own instance pinned itself when it founded.
    expect(fs.store.getGenesisPin(H)).toBe(founder.pk);
    expect((await readerView(fs, H)).genesis).toBe(founder.pk);

    // The pin survives a restart of the store (it is persisted with it).
    const snap = reader.store.snapshot();
    expect(snap.cursors.some(([, v]) => v?.pubkey === founder.pk)).toBe(true);

    // The residual (GENESIS.md): a reader that first meets this legacy holon
    // AFTER the attack has nothing to tell the two apart and takes the earliest.
    const late = make(key().sk);
    await late.ready();
    expect((await readerView(late, H)).genesis).toBe(attacker.pk);
    // …which an operator corrects by pinning the known founder.
    await late.setGenesis(H, founder.pk);
    expect((await readerView(late, H)).genesis).toBe(founder.pk);
  }, 30000);
});
