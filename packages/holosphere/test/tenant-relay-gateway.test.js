// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The tenant relay of deploy/relay/: the NIP-42 gateway in front of a plain
 * relay (mini-relay standing in for strfry). A member's instance with
 * `nostr.auth` authenticates and round-trips; an unauthenticated reader gets
 * nothing; a stranger is restricted; the write policy admits gift wraps to
 * members only.
 */
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { generateSecretKey, getPublicKey, signEvent } from '../nostr-events.js';
import { startGateway, sameRelay, authVerdict } from '../../../deploy/relay/auth-gateway.mjs';
import { parseAllowList, writeVerdict } from '../../../deploy/relay/policy.mjs';
import { WebSocket, WebSocketServer } from 'ws';
import { verifyEvent } from 'nostr-tools/pure';

const deps = { WebSocket, WebSocketServer, verifyEvent };

const APP = 'gateway-test';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, timeout = 10000, step = 50) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await pred()) return true; await wait(step); }
  return false;
}

describe('tenant relay policy', () => {
  const member = getPublicKey(generateSecretKey());
  const allow = parseAllowList(`# members\n${member}\nnot-a-key\n\n${'AB'.repeat(32)} # upper-case is fine\n`);

  test('the allow-list parses hex keys only', () => {
    expect([...allow]).toEqual([member, 'ab'.repeat(32)]);
  });

  test('members write; a gift wrap to members passes; strangers and AUTH events do not', () => {
    expect(writeVerdict({ kind: 30078, pubkey: member, tags: [] }, allow)).toBe('');
    expect(writeVerdict({ kind: 30078, pubkey: 'cd'.repeat(32), tags: [] }, allow)).toMatch(/^blocked:/);
    expect(writeVerdict({ kind: 1059, pubkey: 'cd'.repeat(32), tags: [['p', member]] }, allow)).toBe('');
    expect(writeVerdict({ kind: 1059, pubkey: 'cd'.repeat(32), tags: [['p', member], ['p', 'ef'.repeat(32)]] }, allow)).toMatch(/^blocked:/);
    expect(writeVerdict({ kind: 1059, pubkey: 'cd'.repeat(32), tags: [] }, allow)).toMatch(/^blocked:/);
    expect(writeVerdict({ kind: 22242, pubkey: member, tags: [] }, allow)).toMatch(/^invalid:/);
  });

  test('sameRelay ignores case, default ports and trailing slashes', () => {
    expect(sameRelay('wss://Relay.Acme.example/', 'wss://relay.acme.example:443')).toBe(true);
    expect(sameRelay('wss://relay.acme.example', 'wss://relay.other.example')).toBe(false);
  });

  test('authVerdict checks kind, challenge, relay, freshness, signature and membership', () => {
    const sk = generateSecretKey();
    const ok = new Set([getPublicKey(sk)]);
    const now = Math.floor(Date.now() / 1000);
    const evt = (over = {}) => signEvent({ kind: 22242, created_at: now, content: '', tags: [['relay', 'wss://r.example'], ['challenge', 'c1']], ...over }, sk);
    const ctx = { challenge: 'c1', relayUrl: 'wss://r.example', allow: () => ok, verifyEvent };
    expect(authVerdict(evt(), ctx)).toBe('');
    expect(authVerdict(evt({ kind: 1 }), ctx)).toMatch(/kind-22242/);
    expect(authVerdict(evt(), { ...ctx, challenge: 'c2' })).toMatch(/challenge/);
    expect(authVerdict(evt(), { ...ctx, relayUrl: 'wss://other.example' })).toMatch(/relay/);
    expect(authVerdict(evt({ created_at: now - 3600 }), ctx)).toMatch(/stale/);
    expect(authVerdict({ ...evt(), content: 'tampered' }, ctx)).toMatch(/signature/);
    expect(authVerdict(evt(), { ...ctx, allow: () => new Set() })).toMatch(/^restricted:/);
  });
});

describe('tenant relay gateway (NIP-42 in front of a plain relay)', () => {
  const spheres = [];
  const servers = [];
  const make = (url, sk, auth) => {
    const s = new HoloSphere({
      appName: APP, privateKey: sk, relays: [url],
      store: { adapter: 'memory' },
      nostr: { syncTimeoutMs: 1500, freshnessMs: 0, grants: false, projections: [], reverseSync: false, ...(auth !== undefined ? { auth } : {}) },
    });
    spheres.push(s);
    return s;
  };

  afterAll(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* ignore */ } }
    for (const r of servers.splice(0).reverse()) { try { await r.close(); } catch { /* ignore */ } }
    await wait(200);
    for (const h of (typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [])) {
      if (h?.constructor?.name === 'Socket' && typeof h.unref === 'function') h.unref();
    }
  }, 30000);

  test('members round-trip through the gateway; anonymous REQs are closed; strangers are restricted', async () => {
    const alice = generateSecretKey();
    const bob = generateSecretKey();
    const stranger = generateSecretKey();
    const upstream = await startRelay();
    servers.push(upstream);
    const gw = await startGateway({ port: 0, host: '127.0.0.1', upstream: upstream.url, deps, allow: new Set([getPublicKey(alice), getPublicKey(bob)]) });
    servers.push(gw);

    const a = make(gw.url, alice, true);
    await a.ready();
    await a.put('org', 'quests', { id: 'q1', title: 'Members only' });
    expect(await waitFor(() => upstream.count() >= 1)).toBe(true);
    expect(await waitFor(async () => (await a.getOutbox()).length === 0)).toBe(true);

    const b = make(gw.url, bob, true);
    expect((await b.get('org', 'quests', 'q1'))?.title).toBe('Members only');

    // A bare client that never authenticates: its REQ is closed, nothing leaks.
    const seen = [];
    const ws = new WebSocket(gw.url);
    await new Promise((r) => ws.on('open', r));
    ws.on('message', (d) => seen.push(JSON.parse(d.toString())));
    ws.send(JSON.stringify(['REQ', 's1', { kinds: [30078] }]));
    expect(await waitFor(() => seen.some((m) => m[0] === 'CLOSED'))).toBe(true);
    expect(seen.find((m) => m[0] === 'CLOSED')[2]).toMatch(/^auth-required:/);
    expect(seen.some((m) => m[0] === 'EVENT')).toBe(false);
    ws.close();

    // A stranger's key is refused at AUTH: it reads nothing and its write
    // never reaches the store.
    const s = make(gw.url, stranger, true);
    expect(await s.get('org', 'quests', 'q1')).toBeNull();
    await s.put('org', 'quests', { id: 'q9', title: 'intrusion' });
    await wait(1000);
    expect(upstream.events().every((e) => e.pubkey !== getPublicKey(stranger))).toBe(true);
  }, 30000);
});
