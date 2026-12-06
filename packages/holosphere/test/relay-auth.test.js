// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * NIP-42 AUTH against a tenant-style relay (mini-relay `auth` mode: AUTH
 * required for REQ and EVENT, members allow-listed). A member's instance
 * configured with `nostr.auth` answers the challenge and reads/writes as
 * usual; an instance without it, or a stranger's key, gets nothing through.
 */
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { generateSecretKey, getPublicKey } from '../nostr-events.js';
import { authPredicate, authRelayOf, AUTH_KIND } from '../relay-transport.js';

const APP = 'auth-test';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, timeout = 10000, step = 50) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await pred()) return true; await wait(step); }
  return false;
}

describe('NIP-42 helpers', () => {
  test('authPredicate: none by default, every relay, a list, or a predicate', () => {
    const relays = ['wss://a.example', 'wss://b.example'];
    expect(authPredicate(false, relays)('wss://a.example')).toBe(false);
    expect(authPredicate(undefined, relays)('wss://a.example')).toBe(false);
    expect(authPredicate(true, relays)('wss://a.example/')).toBe(true);
    expect(authPredicate(true, relays)('wss://c.example')).toBe(false);
    const listed = authPredicate(['wss://b.example'], relays);
    expect(listed('wss://a.example')).toBe(false);
    expect(listed('wss://b.example/')).toBe(true);
    expect(authPredicate((u) => u.includes('a.'), relays)('wss://a.example')).toBe(true);
  });

  test('authRelayOf reads the relay tag of a challenge template', () => {
    expect(authRelayOf({ kind: AUTH_KIND, tags: [['relay', 'wss://x/'], ['challenge', 'c']] })).toBe('wss://x/');
    expect(authRelayOf({ kind: AUTH_KIND, tags: [] })).toBe('');
  });
});

describe('relay transport: NIP-42 AUTH', () => {
  const spheres = [];
  const relays = [];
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
    for (const r of relays.splice(0)) { try { await r.close(); } catch { /* ignore */ } }
    await wait(200);
    for (const h of (typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [])) {
      if (h?.constructor?.name === 'Socket' && typeof h.unref === 'function') h.unref();
    }
  }, 30000);

  test('a member authenticates, writes, and another member reads it back', async () => {
    const alice = generateSecretKey();
    const bob = generateSecretKey();
    const relay = await startRelay({ auth: { read: true, write: true, allow: [getPublicKey(alice), getPublicKey(bob)] } });
    relays.push(relay);

    const a = make(relay.url, alice, true);
    await a.ready();
    await a.put('org', 'quests', { id: 'q1', title: 'Members only' });
    expect(await waitFor(() => relay.count() >= 1)).toBe(true);
    expect(await waitFor(async () => (await a.getOutbox()).length === 0)).toBe(true);
    expect(relay.auths().some((x) => x.ok && x.pubkey === getPublicKey(alice))).toBe(true);
    expect(a._relayTransport.authenticatedRelays().length).toBe(1);

    const b = make(relay.url, bob, [relay.url]);
    expect((await b.get('org', 'quests', 'q1'))?.title).toBe('Members only');
    expect(relay.auths().some((x) => x.ok && x.pubkey === getPublicKey(bob))).toBe(true);
  }, 30000);

  test('without auth configured nothing is read or written, and no AUTH is sent', async () => {
    const member = generateSecretKey();
    const relay = await startRelay({ auth: { read: true, write: true, allow: [getPublicKey(member)] } });
    relays.push(relay);
    const seeded = make(relay.url, member, true);
    await seeded.put('org', 'quests', { id: 'q1', title: 'hidden' });
    expect(await waitFor(() => relay.count() >= 1)).toBe(true);

    const anon = make(relay.url, member, undefined); // same key, but auth off
    expect(await anon.get('org', 'quests', 'q2')).toBeNull();
    await anon.put('org', 'quests', { id: 'q2', title: 'stays home' });
    await wait(1000);
    expect(relay.events().some((e) => e.tags.some((t) => t[0] === 'd' && t[1].endsWith('/q2')))).toBe(false);
    // Still owed: an auth-required refusal is not terminal.
    expect((await anon.getOutbox()).length).toBe(1);
    expect(relay.auths().filter((x) => x.ok).length).toBe(1); // only `seeded` authenticated
  }, 30000);

  test('auth naming another relay never answers this one', async () => {
    const member = generateSecretKey();
    const relay = await startRelay({ auth: { read: true, write: true, allow: [getPublicKey(member)] } });
    relays.push(relay);
    const s = make(relay.url, member, ['wss://somewhere-else.example']);
    await s.put('org', 'quests', { id: 'q3', title: 'x' });
    await wait(1000);
    expect(relay.auths()).toEqual([]);
    expect(relay.count()).toBe(0);
  }, 30000);

  test('a stranger authenticates but is restricted: its writes stay off the relay, held for the day it is let in', async () => {
    const member = generateSecretKey();
    const stranger = generateSecretKey();
    const relay = await startRelay({ auth: { read: true, write: true, allow: [getPublicKey(member)] } });
    relays.push(relay);
    const m = make(relay.url, member, true);
    await m.put('org', 'quests', { id: 'q4', title: 'internal' });
    expect(await waitFor(() => relay.count() >= 1)).toBe(true);

    const s = make(relay.url, stranger, true);
    expect(await s.get('org', 'quests', 'q4')).toBeNull();
    await s.put('org', 'quests', { id: 'q5', title: 'intrusion' });
    // `restricted:` is about the key, and a key can be let in later: the
    // write waits in the outbox (see relay-belfry.test.js for the day it is).
    await wait(1500);
    expect((await s.getOutbox()).length).toBe(1);
    expect(relay.events().every((e) => e.pubkey === getPublicKey(member))).toBe(true);
    expect(relay.auths().some((x) => !x.ok && x.pubkey === getPublicKey(stranger) && /^restricted:/.test(x.reason))).toBe(true);
  }, 30000);
});
