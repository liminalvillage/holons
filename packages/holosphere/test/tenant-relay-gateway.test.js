// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The tenant relay of deploy/relay/: the NIP-42 + NIP-43 gateway in front of
 * a plain relay (mini-relay standing in for strfry).
 *
 *  - policy: members write; the tenant signer's NIP-46 traffic passes for
 *    anyone; the relay's own NIP-43 kinds only from the relay key; what a
 *    non-member may read;
 *  - membership: folded from `_members` logs founded by a bootstrap key,
 *    plus NIP-43 joins, persisted for the strfry write policy;
 *  - the wire: member round-trip, anonymous and stranger reads refused,
 *    join with a claim (and the transport's first-connect join), invalid /
 *    expired / used / foreign claims, leave, 13534 + 8000/8001 following
 *    `_members`, and NIP-46 to the signer from a non-member.
 */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { buildEvent, generateSecretKey, getPublicKey, signEvent } from '../nostr-events.js';
import { mintClaim, signClaimProof, NIP43_MEMBERS_KIND, NIP43_REMOVE_KIND, NIP43_INVITE_KIND } from '../relay-access.js';
import { startGateway, sameRelay, authVerdict, matchesFilter } from '../../../deploy/relay/auth-gateway.mjs';
import { parseKeyList, writeVerdict, guestReadVerdict, loadMembership, isSignerTraffic } from '../../../deploy/relay/policy.mjs';
import { createMembership } from '../../../deploy/relay/membership.mjs';
import { WebSocket, WebSocketServer } from 'ws';

const deps = { WebSocket, WebSocketServer };

const APP = 'gateway-test';
const ORG = 'holon_gatewaytestorg';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);
async function waitFor(pred, timeout = 10000, step = 50) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await pred()) return true; await wait(step); }
  return false;
}
const key = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
let seq = 0;
const membersOp = (sk, item, at = nowSec(), holon = ORG) =>
  buildEvent({ holon, lens: '_members', item: { id: `${item.op}:${item.pubkey ?? 'g'}:${at}:${seq++}`, ...item }, sk, created_at: at });

/** A bare NIP-01 client: AUTH, EVENT → OK, REQ → events until EOSE/CLOSED. */
async function rawClient(url) {
  const ws = new WebSocket(url);
  const inbox = [];
  ws.on('message', (d) => inbox.push(JSON.parse(d.toString())));
  const closed = new Promise((r) => ws.on('close', r));
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const until = async (pred, t = 5000) => {
    const end = Date.now() + t;
    while (Date.now() < end) { const hit = inbox.find(pred); if (hit) return hit; await wait(20); }
    return null;
  };
  let n = 0;
  return {
    ws, inbox, closed, until,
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

/** Publish straight to the upstream relay (a holon's write that already passed the gateway). */
async function seed(upstreamUrl, events) {
  const c = await rawClient(upstreamUrl);
  for (const e of events) await c.publish(e);
  c.close();
}

describe('tenant relay policy', () => {
  const member = getPublicKey(generateSecretKey());
  const signer = getPublicKey(generateSecretKey());
  const relay = getPublicKey(generateSecretKey());
  const stranger = 'cd'.repeat(32);
  const allow = parseKeyList(`# members\n${member}\nnot-a-key\n\n${'AB'.repeat(32)} # upper-case is fine\n`);

  test('the key list parses hex keys only', () => {
    expect([...allow]).toEqual([member, 'ab'.repeat(32)]);
  });

  test('members write; a gift wrap to members passes; strangers and AUTH events do not', () => {
    expect(writeVerdict({ kind: 30078, pubkey: member, tags: [] }, allow)).toBe('');
    expect(writeVerdict({ kind: 30078, pubkey: stranger, tags: [] }, allow)).toMatch(/^blocked:/);
    expect(writeVerdict({ kind: 1059, pubkey: stranger, tags: [['p', member]] }, allow)).toBe('');
    expect(writeVerdict({ kind: 1059, pubkey: stranger, tags: [['p', member], ['p', 'ef'.repeat(32)]] }, allow)).toMatch(/^blocked:/);
    expect(writeVerdict({ kind: 1059, pubkey: stranger, tags: [] }, allow)).toMatch(/^blocked:/);
    expect(writeVerdict({ kind: 22242, pubkey: member, tags: [] }, allow)).toMatch(/^invalid:/);
    expect(writeVerdict({ kind: 28934, pubkey: member, tags: [] }, allow)).toMatch(/^invalid:/);
  });

  test('NIP-46 (24133) passes for anyone when it is the signer\'s traffic, and only then', () => {
    const ctx = { signer, relay };
    expect(writeVerdict({ kind: 24133, pubkey: stranger, tags: [['p', signer]] }, allow, ctx)).toBe('');
    expect(writeVerdict({ kind: 24133, pubkey: signer, tags: [['p', stranger]] }, allow, ctx)).toBe('');
    expect(writeVerdict({ kind: 24133, pubkey: stranger, tags: [['p', 'ef'.repeat(32)]] }, allow, ctx)).toMatch(/^blocked:/);
    expect(writeVerdict({ kind: 24133, pubkey: stranger, tags: [['p', signer]] }, allow, {})).toMatch(/^blocked:/);
    expect(writeVerdict({ kind: 1, pubkey: stranger, tags: [['p', signer]] }, allow, ctx)).toMatch(/^blocked:/);
    expect(isSignerTraffic({ kind: 24133, pubkey: stranger, tags: [['p', signer.toUpperCase()]] }, signer)).toBe(true);
  });

  test('the relay\'s own NIP-43 kinds come from the relay key only — not even a member forges them', () => {
    for (const kind of [13534, 8000, 8001, 33534, 28935]) {
      expect(writeVerdict({ kind, pubkey: relay, tags: [] }, allow, { relay })).toBe('');
      expect(writeVerdict({ kind, pubkey: member, tags: [] }, allow, { relay })).toMatch(/^blocked:/);
    }
  });

  test('a non-member reads only NIP-46 replies addressed to itself (before AUTH: only the signer\'s)', () => {
    const me = stranger;
    expect(guestReadVerdict([{ kinds: [24133], '#p': [me] }], { pubkey: me, signer })).toBe('');
    expect(guestReadVerdict([{ kinds: [24133], '#p': ['ef'.repeat(32)] }], { pubkey: me, signer })).toMatch(/^restricted:/);
    expect(guestReadVerdict([{ kinds: [24133, 1], '#p': [me] }], { pubkey: me, signer })).toMatch(/^restricted:/);
    expect(guestReadVerdict([{ kinds: [24133] }], { pubkey: me, signer })).toMatch(/^restricted:/);
    expect(guestReadVerdict([{ kinds: [30078] }], { pubkey: me, signer })).toMatch(/^restricted:/);
    expect(guestReadVerdict([{ kinds: [24133], '#p': [me] }], { pubkey: me })).toMatch(/^restricted:/);
    expect(guestReadVerdict([{ kinds: [24133], '#p': [me], authors: [signer] }], { pubkey: null, signer })).toBe('');
    expect(guestReadVerdict([{ kinds: [24133], '#p': [me] }], { pubkey: null, signer })).toMatch(/^auth-required:/);
  });

  test('sameRelay ignores case, default ports and trailing slashes', () => {
    expect(sameRelay('wss://Relay.Acme.example/', 'wss://relay.acme.example:443')).toBe(true);
    expect(sameRelay('wss://relay.acme.example', 'wss://relay.other.example')).toBe(false);
  });

  test('authVerdict checks kind, challenge, relay, freshness and signature (membership is decided per message)', () => {
    const sk = generateSecretKey();
    const now = nowSec();
    const evt = (over = {}) => signEvent({ kind: 22242, created_at: now, content: '', tags: [['relay', 'wss://r.example'], ['challenge', 'c1']], ...over }, sk);
    const ctx = { challenge: 'c1', relayUrl: 'wss://r.example' };
    expect(authVerdict(evt(), ctx)).toBe('');
    expect(authVerdict(evt({ kind: 1 }), ctx)).toMatch(/kind-22242/);
    expect(authVerdict(evt(), { ...ctx, challenge: 'c2' })).toMatch(/challenge/);
    expect(authVerdict(evt(), { ...ctx, relayUrl: 'wss://other.example' })).toMatch(/relay/);
    expect(authVerdict(evt({ created_at: now - 3600 }), ctx)).toMatch(/stale/);
    expect(authVerdict({ ...evt(), content: 'tampered' }, ctx)).toMatch(/signature/);
  });

  test('matchesFilter follows NIP-01', () => {
    const e = { id: 'x', pubkey: relay, kind: 13534, created_at: 10, tags: [['-'], ['member', member]] };
    expect(matchesFilter({ kinds: [13534] }, e)).toBe(true);
    expect(matchesFilter({ kinds: [8000] }, e)).toBe(false);
    expect(matchesFilter({ authors: [relay], '#member': [member] }, e)).toBe(true);
    expect(matchesFilter({ since: 11 }, e)).toBe(false);
  });
});

describe('tenant relay membership (fold + joins + state file)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'holons-membership-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const owner = key(), alice = key(), bob = key(), outsider = key(), relay = key();

  test('seats come from logs founded by a bootstrap key; a member founding a holon of their own widens nothing', () => {
    const file = join(dir, 'a.json');
    const changes = [];
    const m = createMembership({ bootstrap: () => new Set([owner.pk]), stateFile: file, relayPubkey: relay.pk, onChange: (d) => changes.push(d) });
    // Fail closed before the fold: bootstrap + relay only.
    expect(m.allow()).toEqual(new Set([owner.pk, relay.pk]));
    expect(loadMembership(file)).toEqual({ members: new Set([owner.pk, relay.pk]), relay: relay.pk });
    const t = nowSec() - 1000;
    for (const e of [
      membersOp(owner.sk, { op: 'genesis' }, t),
      membersOp(owner.sk, { op: 'add', pubkey: alice.pk, role: 'admin' }, t + 1),
      membersOp(owner.sk, { op: 'add', pubkey: bob.pk, role: 'member' }, t + 2),
      // Bob founds his own holon and seats an outsider: not the tenant's.
      membersOp(bob.sk, { op: 'genesis' }, t + 3, 'holon_bobsown'),
      membersOp(bob.sk, { op: 'add', pubkey: outsider.pk, role: 'member' }, t + 4, 'holon_bobsown'),
    ]) m.ingest(e);
    m.fold();
    expect(m.allow()).toEqual(new Set([owner.pk, relay.pk, alice.pk, bob.pk]));
    // The first report is against an empty state file: everyone is new.
    expect(changes.at(-1).added).toEqual([owner.pk, relay.pk, alice.pk, bob.pk].sort());
    expect(m.mayInvite(alice.pk)).toBe(true);
    expect(m.mayInvite(bob.pk)).toBe(false);
    expect(loadMembership(file).members.has(bob.pk)).toBe(true);

    // A leave holds until the key is seated again.
    m.leave(bob.pk);
    expect(m.isMember(bob.pk)).toBe(false);
    m.ingest(membersOp(owner.sk, { op: 'add', pubkey: bob.pk, role: 'member' }, nowSec() + 5));
    m.fold();
    expect(m.isMember(bob.pk)).toBe(true);

    // A restart reads the joins and leaves back; the fold starts over (fail closed).
    m.recordClaim('a'.repeat(32), { by: alice.pk, to: null, exp: nowSec() + 60 });
    m.join(outsider.pk, 'a'.repeat(32));
    const again = createMembership({ bootstrap: () => new Set([owner.pk]), stateFile: file, relayPubkey: relay.pk });
    expect(again.allow()).toEqual(new Set([owner.pk, relay.pk, outsider.pk]));
    expect(again.claim('a'.repeat(32))).toMatchObject({ by: alice.pk, usedBy: outsider.pk });
  });

  test('a NIP-43 join is spent when a member manager removes the key after it joined', () => {
    const m = createMembership({ bootstrap: () => new Set([owner.pk]), relayPubkey: relay.pk });
    const t = nowSec() - 100;
    m.ingest(membersOp(owner.sk, { op: 'genesis' }, t));
    m.ingest(membersOp(owner.sk, { op: 'add', pubkey: bob.pk, role: 'member' }, t + 1));
    m.fold();
    m.join(outsider.pk, 'b'.repeat(32));
    // A plain member's removal does not count; nor does one dated before the join.
    m.ingest(membersOp(bob.sk, { op: 'remove', pubkey: outsider.pk }, nowSec() + 1));
    m.ingest(membersOp(owner.sk, { op: 'remove', pubkey: outsider.pk }, t + 2));
    m.fold();
    expect(m.isMember(outsider.pk)).toBe(true);
    m.ingest(membersOp(owner.sk, { op: 'add', pubkey: outsider.pk, role: 'member' }, nowSec() + 2));
    m.fold();
    expect(m.isMember(outsider.pk)).toBe(true);
    m.ingest(membersOp(owner.sk, { op: 'remove', pubkey: outsider.pk }, nowSec() + 3));
    m.fold();
    expect(m.isMember(outsider.pk)).toBe(false);
  });

  test('MEMBER_HOLONS names the holons that count', () => {
    const m = createMembership({ bootstrap: () => new Set(), relayPubkey: relay.pk, holons: ['holon_bobsown'] });
    m.ingest(membersOp(owner.sk, { op: 'genesis' }, 1));
    m.ingest(membersOp(bob.sk, { op: 'genesis' }, 2, 'holon_bobsown'));
    m.fold();
    expect(m.allow()).toEqual(new Set([relay.pk, bob.pk]));
  });
});

describe('tenant relay gateway (NIP-42 + NIP-43 in front of a plain relay)', () => {
  const spheres = [];
  const servers = [];
  const clients = [];
  const dir = mkdtempSync(join(tmpdir(), 'holons-gateway-'));
  const make = (url, sk, nostr = {}) => {
    const s = new HoloSphere({
      appName: APP, privateKey: sk, relays: [url],
      store: { adapter: 'memory' },
      nostr: { syncTimeoutMs: 1500, freshnessMs: 0, grants: false, projections: [], reverseSync: false, auth: true, ...nostr },
    });
    spheres.push(s);
    return s;
  };
  const client = async (url) => { const c = await rawClient(url); clients.push(c); return c; };

  const owner = key(), alice = key(), bob = key(), signer = key(), relayKey = key();
  let upstream, gw;

  beforeAll(async () => {
    upstream = await startRelay();
    servers.push(upstream);
    const t = nowSec() - 60;
    await seed(upstream.url, [
      membersOp(owner.sk, { op: 'genesis' }, t),
      membersOp(owner.sk, { op: 'add', pubkey: alice.pk, role: 'member' }, t + 1),
      membersOp(owner.sk, { op: 'add', pubkey: bob.pk, role: 'member' }, t + 2),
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
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* ignore */ } }
    for (const r of servers.splice(0).reverse()) { try { await r.close(); } catch { /* ignore */ } }
    rmSync(dir, { recursive: true, force: true });
    await wait(200);
    for (const h of (typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [])) {
      if (h?.constructor?.name === 'Socket' && typeof h.unref === 'function') h.unref();
    }
  }, 30000);

  test('NIP-11 advertises 42 and 43 and names the relay key as `self`', async () => {
    const res = await fetch(gw.url.replace(/^ws/, 'http'), { headers: { Accept: 'application/nostr+json' } });
    const doc = await res.json();
    expect(doc.self).toBe(relayKey.pk);
    expect(doc.supported_nips).toEqual(expect.arrayContaining([42, 43, 70]));
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  test('membership is the `_members` fold plus bootstrap, persisted for the write policy', () => {
    expect(gw.membership.allow()).toEqual(new Set([owner.pk, alice.pk, bob.pk, signer.pk, relayKey.pk]));
    const state = JSON.parse(readFileSync(join(dir, 'membership.json'), 'utf8'));
    expect(state.relay).toBe(relayKey.pk);
    expect(state.members).toEqual(expect.arrayContaining([alice.pk, bob.pk]));
  });

  test('members round-trip through the gateway; anonymous REQs are closed; strangers are restricted', async () => {
    const stranger = generateSecretKey();
    const a = make(gw.url, alice.sk);
    await a.ready();
    await a.put('org', 'quests', { id: 'q1', title: 'Members only' });
    expect(await waitFor(() => upstream.events().some((e) => e.kind === 30078 && e.pubkey === alice.pk && e.content.includes('Members only')))).toBe(true);
    expect(await waitFor(async () => (await a.getOutbox()).length === 0)).toBe(true);

    const b = make(gw.url, bob.sk);
    expect((await b.get('org', 'quests', 'q1'))?.title).toBe('Members only');

    // A bare client that never authenticates: its REQ is closed, nothing leaks.
    const anon = await client(gw.url);
    const r = await anon.req([{ kinds: [30078] }]);
    expect(r.closed).toMatch(/^auth-required:/);
    expect(r.events).toEqual([]);

    // A stranger may authenticate, but reads nothing and its write never
    // reaches the store.
    const s = make(gw.url, stranger);
    expect(await s.get('org', 'quests', 'q1')).toBeNull();
    await s.put('org', 'quests', { id: 'q9', title: 'intrusion' });
    await wait(1000);
    expect(upstream.events().every((e) => e.pubkey !== getPublicKey(stranger))).toBe(true);
  }, 30000);

  test('a claim minted for an invite key admits the invitee on first connect (NIP-43 join in the transport)', async () => {
    // The owner (rank owner) asks the relay for a claim aimed at an invite key.
    const ownerHs = make(gw.url, owner.sk);
    const invite = key();
    const minted = await ownerHs.requestRelayClaim({ to: invite.pk });
    expect(minted?.claim).toMatch(/^h43\./);
    expect(minted.relay).toBe(gw.url);

    // A newcomer holding the link (claim + the invite token's proof) joins on
    // first connect and reads at once.
    const newcomer = key();
    const ticket = { claim: minted.claim, proof: signClaimProof(minted.claim, newcomer.pk, invite.sk) };
    const n = make(gw.url, newcomer.sk, { claim: ticket });
    expect((await n.get('org', 'quests', 'q1'))?.title).toBe('Members only');
    expect(gw.membership.isMember(newcomer.pk)).toBe(true);

    // Joining again is a duplicate (OK true); the claim is spent for anyone else.
    expect(await n.joinRelays(ticket)).toEqual([{ relay: gw.url, ok: true, message: 'duplicate: you are already a member of this relay.' }]);
    const thief = key();
    const t = make(gw.url, thief.sk);
    const stolen = await t.joinRelays({ claim: minted.claim, proof: signClaimProof(minted.claim, thief.pk, invite.sk) });
    expect(stolen).toEqual([{ relay: gw.url, ok: false, message: 'restricted: that invite code has already been used.' }]);
  }, 30000);

  test('nip43: false (shared tier) skips NIP-43 entirely even on a relay that advertises it', async () => {
    const ownerHs = make(gw.url, owner.sk, { nip43: false });
    const invite = key();
    expect(await ownerHs.requestRelayClaim({ to: invite.pk })).toBeNull();
    const newcomer = key();
    const n = make(gw.url, newcomer.sk, { nip43: false, claim: { claim: 'h43.whatever' } });
    expect(await n.joinRelays({ claim: 'h43.whatever' })).toEqual([]);
    await n.get('org', 'quests', 'q1').catch(() => null);
    expect(gw.membership.isMember(newcomer.pk)).toBe(false);
    expect(upstream.events().some((e) => e.kind === 28934 && e.pubkey === newcomer.pk)).toBe(false);
  }, 30000);

  test('invalid, expired, foreign and unminted claims are restricted; only an inviting rank mints', async () => {
    const c = await client(gw.url);
    const k = key();
    expect((await c.auth(k.sk)).ok).toBe(true);
    const join = (tags, sk = k.sk) => c.publish(signEvent({ kind: 28934, created_at: nowSec(), tags: [['-'], ...tags], content: '' }, sk));

    expect(await join([['claim', 'nonsense']])).toEqual({ ok: false, message: 'restricted: that is an invalid invite code.' });
    const expired = mintClaim({ relaySecretKey: relayKey.sk, ttlSec: -10 });
    expect(await join([['claim', expired]])).toEqual({ ok: false, message: 'restricted: that invite code is expired.' });
    // Signed by the relay key but never minted (recorded) here.
    expect(await join([['claim', mintClaim({ relaySecretKey: relayKey.sk })]])).toEqual({ ok: false, message: 'restricted: that is an invalid invite code.' });
    // Signed by another key.
    expect(await join([['claim', mintClaim({ relaySecretKey: key().sk })]])).toMatchObject({ ok: false, message: 'restricted: that is an invalid invite code.' });

    // Bob is a plain member: the relay mints nothing for him.
    const b = await client(gw.url);
    await b.auth(bob.sk);
    expect((await b.req([{ kinds: [NIP43_INVITE_KIND] }])).closed).toMatch(/^restricted:/);

    // The owner mints a claim targeted at someone else: without that key's proof it is not ours.
    const o = await client(gw.url);
    await o.auth(owner.sk);
    const other = key();
    const r = await o.req([{ kinds: [NIP43_INVITE_KIND], '#p': [other.pk] }]);
    expect(r.events).toHaveLength(1);
    expect(r.events[0].pubkey).toBe(relayKey.pk);
    const claim = r.events[0].tags.find((t) => t[0] === 'claim')[1];
    expect(await join([['claim', claim]])).toEqual({ ok: false, message: 'restricted: that invite code is for another key.' });
    // A stale join request is refused; one sent for another key needs AUTH as that key.
    expect(await c.publish(signEvent({ kind: 28934, created_at: nowSec() - 3600, tags: [['-'], ['claim', claim]], content: '' }, k.sk))).toMatchObject({ ok: false });
    expect(await join([['claim', claim]], key().sk)).toMatchObject({ ok: false, message: expect.stringMatching(/^auth-required:/) });
    // An untargeted claim admits whoever uses it first.
    const open = (await o.req([{ kinds: [NIP43_INVITE_KIND] }])).events[0].tags.find((t) => t[0] === 'claim')[1];
    expect(await join([['claim', open]])).toEqual({ ok: true, message: `info: welcome to ${gw.url}!` });
    expect(gw.membership.isMember(k.pk)).toBe(true);
  }, 30000);

  test('leave (NIP-70 tagged) revokes access and closes the connection', async () => {
    const o = await client(gw.url);
    await o.auth(owner.sk);
    const open = (await o.req([{ kinds: [NIP43_INVITE_KIND] }])).events[0].tags.find((t) => t[0] === 'claim')[1];
    const k = key();
    const c = await client(gw.url);
    await c.auth(k.sk);
    expect((await c.publish(signEvent({ kind: 28934, created_at: nowSec(), tags: [['-'], ['claim', open]], content: '' }, k.sk))).ok).toBe(true);
    expect((await c.req([{ kinds: [30078], limit: 1 }])).closed).toBeNull();

    expect(await c.publish(signEvent({ kind: 28936, created_at: nowSec(), tags: [], content: '' }, k.sk))).toMatchObject({ ok: false, message: expect.stringMatching(/"-" tag/) });
    expect(await c.publish(signEvent({ kind: 28936, created_at: nowSec(), tags: [['-']], content: '' }, k.sk))).toEqual({ ok: true, message: 'info: your access to this relay is revoked.' });
    await c.closed;
    expect(gw.membership.isMember(k.pk)).toBe(false);

    const again = await client(gw.url);
    await again.auth(k.sk);
    expect((await again.req([{ kinds: [30078] }])).closed).toMatch(/^restricted:/);
    // The transport's leave: a bootstrap key cannot leave (the operator removes it).
    const ownerHs = make(gw.url, owner.sk);
    const [res] = await ownerHs.leaveRelays();
    expect(res).toMatchObject({ ok: false, message: expect.stringMatching(/^restricted:.*bootstrap/) });
  }, 30000);

  test('13534 follows the `_members` log: a removal re-signs the list, publishes 8001 and drops the key', async () => {
    const a = await client(gw.url);
    await a.auth(alice.sk);
    const first = await a.req([{ kinds: [NIP43_MEMBERS_KIND, NIP43_REMOVE_KIND] }]);
    const list = first.events.find((e) => e.kind === NIP43_MEMBERS_KIND);
    expect(list.pubkey).toBe(relayKey.pk);
    expect(list.tags[0]).toEqual(['-']);
    expect(list.tags.filter((t) => t[0] === 'member').map((t) => t[1])).toEqual(expect.arrayContaining([alice.pk, bob.pk, owner.pk]));

    const b = await client(gw.url);
    await b.auth(bob.sk);
    // The owner unseats Bob through the gateway; the gateway's own feed from strfry sees it.
    const o = await client(gw.url);
    await o.auth(owner.sk);
    expect((await o.publish(membersOp(owner.sk, { op: 'remove', pubkey: bob.pk }, nowSec()))).ok).toBe(true);

    expect(await waitFor(() => a.eventsOf(first.subId).some((e) => e.kind === NIP43_REMOVE_KIND && e.tags.some((t) => t[0] === 'p' && t[1] === bob.pk)))).toBe(true);
    const latest = a.eventsOf(first.subId).filter((e) => e.kind === NIP43_MEMBERS_KIND).at(-1);
    expect(latest.tags.some((t) => t[0] === 'member' && t[1] === bob.pk)).toBe(false);
    expect(gw.membership.isMember(bob.pk)).toBe(false);
    await b.closed; // Bob's live connection is closed.
  }, 30000);

  test('NIP-46: a non-member reaches the signer (and its replies), nothing else', async () => {
    const browser = key();
    const c = await client(gw.url);
    // Before AUTH, a request to the signer passes; anything else does not.
    const toSigner = signEvent({ kind: 24133, created_at: nowSec(), tags: [['p', signer.pk]], content: 'nip44-ciphertext' }, browser.sk);
    expect(await c.publish(toSigner)).toMatchObject({ ok: true });
    expect(await c.publish(signEvent({ kind: 1, created_at: nowSec(), tags: [], content: 'hi' }, browser.sk))).toMatchObject({ ok: false, message: expect.stringMatching(/^auth-required:/) });

    expect((await c.auth(browser.sk)).ok).toBe(true);
    const elsewhere = signEvent({ kind: 24133, created_at: nowSec(), tags: [['p', alice.pk]], content: 'x' }, browser.sk);
    expect(await c.publish(elsewhere)).toMatchObject({ ok: false, message: expect.stringMatching(/^restricted:/) });
    expect(await c.publish(signEvent({ kind: 30078, created_at: nowSec(), tags: [['d', 'x']], content: '{}' }, browser.sk))).toMatchObject({ ok: false });

    // The signer's reply (the signer is a bootstrap member) reaches the browser's subscription.
    const sub = await c.req([{ kinds: [24133], '#p': [browser.pk] }]);
    expect(sub.closed).toBeNull();
    expect((await c.req([{ kinds: [24133], '#p': [alice.pk] }])).closed).toMatch(/^restricted:/);
    const s = await client(gw.url);
    await s.auth(signer.sk);
    const reply = signEvent({ kind: 24133, created_at: nowSec(), tags: [['p', browser.pk]], content: 'nip44-reply' }, signer.sk);
    expect(await s.publish(reply)).toMatchObject({ ok: true });
    expect(await waitFor(() => c.eventsOf(sub.subId).some((e) => e.id === reply.id))).toBe(true);
    expect(upstream.events().some((e) => e.id === toSigner.id)).toBe(true);
    expect(upstream.events().some((e) => e.id === elsewhere.id)).toBe(false);
  }, 30000);

  test('NIP-70: a protected event is taken only from the key that authenticated', async () => {
    const a = await client(gw.url);
    await a.auth(alice.sk);
    const mine = signEvent({ kind: 30078, created_at: nowSec(), tags: [['-'], ['d', 'p1']], content: '{}' }, alice.sk);
    expect(await a.publish(mine)).toMatchObject({ ok: true });
    const relayed = signEvent({ kind: 30078, created_at: nowSec(), tags: [['-'], ['d', 'p2']], content: '{}' }, owner.sk);
    expect(await a.publish(relayed)).toMatchObject({ ok: false, message: expect.stringMatching(/^auth-required:/) });
  }, 30000);
});

describe('the transport against a relay without NIP-43', () => {
  test('a claim is never sent to a relay that does not advertise NIP-43 (mini-relay)', async () => {
    const relay = await startRelay({ auth: { read: true, write: true } });
    const k = key();
    const hs = new HoloSphere({
      appName: APP, privateKey: k.sk, relays: [relay.url], store: { adapter: 'memory' },
      nostr: { syncTimeoutMs: 1000, freshnessMs: 0, grants: false, projections: [], reverseSync: false, auth: true, claim: { claim: 'h43.whatever' } },
    });
    try {
      await hs.put('org', 'quests', { id: 'q1', title: 'plain' });
      expect(await hs.joinRelays({ claim: 'h43.whatever' })).toEqual([]);
      expect(await hs.requestRelayClaim()).toBeNull();
      expect(await waitFor(() => relay.events().some((e) => e.kind === 30078))).toBe(true);
      expect(relay.events().some((e) => e.kind === 28934)).toBe(false);
    } finally {
      await hs.close();
      await relay.close();
    }
  }, 20000);
});
