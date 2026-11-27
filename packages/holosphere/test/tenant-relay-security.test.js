// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Adversarial cases of the tenant relay gateway (deploy/relay/):
 *
 *  - a member cannot re-found an organization holon with a backdated
 *    `_members` genesis (the fold pins the founder; the gateway refuses the
 *    write);
 *  - claims minted by a key that has since lost the right to invite no longer
 *    admit anyone (offboarding a manager voids their pre-minted claims);
 *  - a connection that re-authenticates as another key is still closed when
 *    the key that opened its subscriptions is removed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRelay } from '../spike/mini-relay.js';
import { buildEvent, generateSecretKey, getPublicKey, signEvent } from '../nostr-events.js';
import { NIP43_INVITE_KIND } from '../relay-access.js';
import { mintHolonId } from '../genesis.js';
import { startGateway } from '../../../deploy/relay/auth-gateway.mjs';
import { createMembership } from '../../../deploy/relay/membership.mjs';
import { WebSocket, WebSocketServer } from 'ws';

const deps = { WebSocket, WebSocketServer };
const ORG = 'holon_gatewaysecurityorg';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);
async function waitFor(pred, timeout = 8000, step = 50) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await pred()) return true; await wait(step); }
  return false;
}
const key = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
let seq = 0;
const membersOp = (sk, item, at = nowSec(), holon = ORG) =>
  buildEvent({ holon, lens: '_members', item: { id: `${item.op}:${item.pubkey ?? 'g'}:${at}:${seq++}`, ...item }, sk, created_at: at });

async function rawClient(url) {
  const ws = new WebSocket(url);
  const inbox = [];
  ws.on('message', (d) => inbox.push(JSON.parse(d.toString())));
  let isClosed = false;
  const closed = new Promise((r) => ws.on('close', () => { isClosed = true; r(); }));
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const until = async (pred, t = 5000) => {
    const end = Date.now() + t;
    while (Date.now() < end) { const hit = inbox.find(pred); if (hit) return hit; await wait(20); }
    return null;
  };
  let n = 0;
  return {
    ws, inbox, closed, until, isClosed: () => isClosed,
    async auth(sk) {
      const ch = await until((m) => m[0] === 'AUTH');
      const evt = signEvent({ kind: 22242, created_at: nowSec(), tags: [['relay', url], ['challenge', ch[1]]], content: '' }, sk);
      ws.send(JSON.stringify(['AUTH', evt]));
      const ok = await until((m) => m[0] === 'OK' && m[1] === evt.id);
      return { ok: ok?.[2], message: ok?.[3] };
    },
    async publish(evt) {
      ws.send(JSON.stringify(['EVENT', evt]));
      const ok = await until((m) => m[0] === 'OK' && m[1] === evt.id);
      return ok ? { ok: ok[2], message: ok[3] } : null;
    },
    async req(filters, subId = `s${n++}`) {
      ws.send(JSON.stringify(['REQ', subId, ...filters]));
      const end = await until((m) => (m[0] === 'EOSE' || m[0] === 'CLOSED') && m[1] === subId);
      return { subId, events: inbox.filter((m) => m[0] === 'EVENT' && m[1] === subId).map((m) => m[2]), closed: end?.[0] === 'CLOSED' ? end[2] : null };
    },
    eventsOf: (subId) => inbox.filter((m) => m[0] === 'EVENT' && m[1] === subId).map((m) => m[2]),
    close: () => ws.close(),
  };
}

async function seed(upstreamUrl, events) {
  const c = await rawClient(upstreamUrl);
  for (const e of events) await c.publish(e);
  c.close();
}

describe('membership fold: a backdated genesis does not re-found a holon', () => {
  const owner = key(), alice = key(), bob = key(), relay = key();

  const seatAll = (m, t) => {
    m.ingest(membersOp(owner.sk, { op: 'genesis' }, t));
    m.ingest(membersOp(owner.sk, { op: 'add', pubkey: alice.pk, role: 'member' }, t + 1));
    m.ingest(membersOp(owner.sk, { op: 'add', pubkey: bob.pk, role: 'member' }, t + 2));
    m.fold();
  };

  test('default scope (founded by a bootstrap key): the seats survive a member\'s earlier genesis', () => {
    const m = createMembership({ bootstrap: () => new Set([owner.pk]), relayPubkey: relay.pk });
    const t = nowSec() - 100;
    seatAll(m, t);
    expect(m.isMember(bob.pk)).toBe(true);
    m.ingest(membersOp(alice.sk, { op: 'genesis' }, t - 10_000));
    m.fold();
    expect(m.isMember(alice.pk)).toBe(true);
    expect(m.isMember(bob.pk)).toBe(true);
    expect(m.genesisOf(ORG)).toBe(owner.pk);
  });

  test('MEMBER_HOLONS scope: a member\'s earlier genesis does not make them the owner', () => {
    const dir = mkdtempSync(join(tmpdir(), 'holons-gw-sec-'));
    try {
      const file = join(dir, 'membership.json');
      const m = createMembership({ bootstrap: () => new Set(), relayPubkey: relay.pk, holons: [ORG], stateFile: file });
      const t = nowSec() - 100;
      seatAll(m, t);
      expect(m.mayInvite(alice.pk)).toBe(false);
      m.ingest(membersOp(alice.sk, { op: 'genesis' }, t - 10_000));
      m.fold();
      expect(m.mayInvite(alice.pk)).toBe(false);
      expect(m.isMember(bob.pk)).toBe(true);
      // The pin persists: a restart that sees the forged genesis first keeps the founder.
      const again = createMembership({ bootstrap: () => new Set(), relayPubkey: relay.pk, holons: [ORG], stateFile: file });
      again.ingest(membersOp(alice.sk, { op: 'genesis' }, t - 10_000));
      seatAll(again, t);
      expect(again.mayInvite(alice.pk)).toBe(false);
      expect(again.genesisOf(ORG)).toBe(owner.pk);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('membership fold: the genesis rule decides before any pin', () => {
  const owner = key(), alice = key(), relay = key();

  test('MEMBER_HOLONS scope, first fold: an earlier genesis by another key never founds a self-certifying holon', () => {
    const C = mintHolonId(owner.pk);
    const m = createMembership({ bootstrap: () => new Set(), relayPubkey: relay.pk, holons: [C] });
    const t = nowSec() - 100;
    // The forged genesis arrives FIRST and is dated earlier: no pin can help here.
    m.ingest(membersOp(alice.sk, { op: 'genesis' }, t - 10_000, C));
    m.ingest(membersOp(alice.sk, { op: 'add', pubkey: alice.pk, role: 'admin' }, t - 9_999, C));
    m.ingest(membersOp(owner.sk, { op: 'genesis' }, t, C));
    m.fold();
    expect(m.genesisOf(C)).toBe(owner.pk);
    expect(m.isMember(owner.pk)).toBe(true);
    expect(m.isMember(alice.pk)).toBe(false);
    expect(m.mayFound(C, alice.pk)).toBe(false);
    expect(m.mayFound(C, owner.pk)).toBe(true);
  });

  test('Telegram ids with named authorities: only the bot founds them', () => {
    const bot = key();
    const T = '-1001112223334';
    const m = createMembership({ bootstrap: () => new Set(), relayPubkey: relay.pk, holons: [T], authorities: [bot.pk] });
    const t = nowSec() - 100;
    m.ingest(membersOp(alice.sk, { op: 'genesis' }, t - 10_000, T));
    m.fold();
    expect(m.genesisOf(T)).toBeNull();
    expect(m.isMember(alice.pk)).toBe(false);
    m.ingest(membersOp(bot.sk, { op: 'genesis' }, t, T));
    m.fold();
    expect(m.genesisOf(T)).toBe(bot.pk);
    expect(m.isMember(bot.pk)).toBe(true);
  });
});

describe('tenant relay gateway: adversarial members', () => {
  const owner = key(), admin = key(), bob = key(), carol = key(), signer = key(), relayKey = key();
  const servers = [];
  const clients = [];
  const dir = mkdtempSync(join(tmpdir(), 'holons-gw-sec-wire-'));
  let upstream, gw;
  const client = async (url) => { const c = await rawClient(url); clients.push(c); return c; };

  beforeAll(async () => {
    upstream = await startRelay();
    servers.push(upstream);
    const t = nowSec() - 60;
    await seed(upstream.url, [
      membersOp(owner.sk, { op: 'genesis' }, t),
      membersOp(owner.sk, { op: 'add', pubkey: admin.pk, role: 'admin' }, t + 1),
      membersOp(owner.sk, { op: 'add', pubkey: bob.pk, role: 'member' }, t + 2),
      membersOp(owner.sk, { op: 'add', pubkey: carol.pk, role: 'member' }, t + 3),
    ]);
    gw = await startGateway({
      port: 0, host: '127.0.0.1', upstream: upstream.url, deps,
      bootstrap: new Set([owner.pk]), relaySecret: relayKey.sk, signerPubkey: signer.pk,
      stateFile: join(dir, 'membership.json'),
    });
    servers.push(gw);
    expect(await gw.ready()).toBe(true);
  }, 20000);

  afterAll(async () => {
    for (const c of clients.splice(0)) { try { c.close(); } catch { /* ignore */ } }
    for (const r of servers.splice(0).reverse()) { try { await r.close(); } catch { /* ignore */ } }
    rmSync(dir, { recursive: true, force: true });
    await wait(200);
    for (const h of (typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [])) {
      if (h?.constructor?.name === 'Socket' && typeof h.unref === 'function') h.unref();
    }
  }, 30000);

  test('a member\'s backdated `_members` genesis for the org holon is refused at the gateway', async () => {
    const b = await client(gw.url);
    expect((await b.auth(bob.sk)).ok).toBe(true);
    const forged = membersOp(bob.sk, { op: 'genesis' }, nowSec() - 86_400);
    const res = await b.publish(forged);
    expect(res).toMatchObject({ ok: false, message: expect.stringMatching(/^blocked:/) });
    await wait(200);
    expect(upstream.events().some((e) => e.id === forged.id)).toBe(false);
    // A genesis for a brand-new holon of one's own is still a normal write.
    const own = membersOp(bob.sk, { op: 'genesis' }, nowSec(), 'holon_bobsownteam');
    expect(await b.publish(own)).toMatchObject({ ok: true });
    // So is one for a self-certifying id minted for bob…
    expect(await b.publish(membersOp(bob.sk, { op: 'genesis' }, nowSec(), mintHolonId(bob.pk)))).toMatchObject({ ok: true });
    // …but not for one minted for another key, even one this relay has never seen (genesis.js).
    const squat = membersOp(bob.sk, { op: 'genesis' }, nowSec() - 86_400, mintHolonId(owner.pk));
    expect(await b.publish(squat)).toMatchObject({ ok: false, message: expect.stringMatching(/^blocked: this key cannot found/) });
    // …nor for someone else's personal holon.
    expect(await b.publish(membersOp(bob.sk, { op: 'genesis' }, nowSec(), carol.pk))).toMatchObject({ ok: false, message: expect.stringMatching(/^blocked:/) });
  }, 20000);

  test('claims minted by an inviter who is then removed admit nobody', async () => {
    const a = await client(gw.url);
    expect((await a.auth(admin.sk)).ok).toBe(true);
    const r = await a.req([{ kinds: [NIP43_INVITE_KIND] }]);
    const claim = r.events[0]?.tags.find((t) => t[0] === 'claim')?.[1];
    expect(claim).toMatch(/^h43\./);

    // The owner removes the admin.
    await seed(upstream.url, [membersOp(owner.sk, { op: 'remove', pubkey: admin.pk }, nowSec())]);
    expect(await waitFor(() => !gw.membership.isMember(admin.pk))).toBe(true);

    // The removed admin comes back with a fresh key and their pre-minted claim.
    const fresh = key();
    const c = await client(gw.url);
    expect((await c.auth(fresh.sk)).ok).toBe(true);
    const join = signEvent({ kind: 28934, created_at: nowSec(), tags: [['-'], ['claim', claim]], content: '' }, fresh.sk);
    expect(await c.publish(join)).toMatchObject({ ok: false, message: expect.stringMatching(/^restricted:/) });
    expect(gw.membership.isMember(fresh.pk)).toBe(false);
  }, 20000);

  test('re-authenticating as another key does not keep a removed member\'s subscriptions alive', async () => {
    const c = await client(gw.url);
    expect((await c.auth(carol.sk)).ok).toBe(true);
    const sub = await c.req([{ kinds: [30078], '#l': ['quests'] }]);
    expect(sub.closed).toBeNull();
    // Carol switches the connection to a throwaway key before she is removed.
    const throwaway = key();
    await c.auth(throwaway.sk);
    await seed(upstream.url, [membersOp(owner.sk, { op: 'remove', pubkey: carol.pk }, nowSec())]);
    expect(await waitFor(() => !gw.membership.isMember(carol.pk))).toBe(true);
    // New org data written after the removal must not reach her.
    const later = buildEvent({ holon: ORG, lens: 'quests', item: { id: 'after-removal', title: 'secret plan' }, sk: owner.sk });
    await seed(upstream.url, [later]);
    await waitFor(() => c.isClosed(), 1500);
    expect(c.eventsOf(sub.subId).some((e) => e.id === later.id)).toBe(false);
    expect(c.isClosed()).toBe(true);
  }, 20000);
});
