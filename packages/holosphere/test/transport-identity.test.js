// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The relay transport signs as whoever is signed in NOW. It is started once
 * (with the key the instance had then) and outlives logins and logouts, so
 * it must follow them: after `logout()` nothing more goes out under the key
 * that left, and after `login()` the relay-facing identity (NIP-42 AUTH, the
 * transport's own envelopes) is the new key, not the one it was started with.
 */
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { generateSecretKey, getPublicKey } from '../nostr-events.js';

const APP = 'transport-identity-test';
const HOLON = 'tid-holon';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, timeout = 8000, step = 50) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await pred()) return true; await wait(step); }
  return false;
}

describe('relay transport follows the signed-in identity', () => {
  const spheres = [];
  const relays = [];
  const make = (url, sk, nostr = {}) => {
    const s = new HoloSphere({
      appName: APP, ...(sk ? { privateKey: sk } : {}), relays: [url],
      store: { adapter: 'memory' },
      nostr: { syncTimeoutMs: 1500, freshnessMs: 0, grants: false, projections: [], reverseSync: false, ...nostr },
    });
    spheres.push(s);
    return s;
  };
  const at = (relay, id) => relay.events().filter((e) => e.kind === 30078 && e.tags.some((t) => t[0] === 'd' && String(t[1]).endsWith(`/${id}`)));

  afterAll(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* ignore */ } }
    for (const r of relays.splice(0)) { try { await r.close(); } catch { /* ignore */ } }
    await wait(200);
    for (const h of (typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [])) {
      if (h?.constructor?.name === 'Socket' && typeof h.unref === 'function') h.unref();
    }
  }, 30000);

  test('after logout nothing is published under the key that left; the write stays local', async () => {
    const relay = await startRelay();
    relays.push(relay);
    const sk = generateSecretKey();
    const s = make(relay.url, sk);
    await s.ready();

    await s.put(HOLON, 'notes', { id: 'before', text: 'signed in' });
    expect(await waitFor(() => at(relay, 'before').length === 1)).toBe(true);
    expect(at(relay, 'before')[0].pubkey).toBe(getPublicKey(sk));

    await s.logout();
    await s.put(HOLON, 'notes', { id: 'after', text: 'signed out' });
    await s.delete(HOLON, 'notes', 'before');
    await wait(600);

    expect(at(relay, 'after')).toHaveLength(0);
    expect(at(relay, 'before')).toHaveLength(1);                    // no tombstone went out either
    expect(relay.events().filter((e) => e.pubkey === getPublicKey(sk))).toHaveLength(1);
    expect((await s.get(HOLON, 'notes', 'after'))?.text).toBe('signed out');   // kept locally
    expect(s._relayTransport.pubkey).toBe('');
  }, 30000);

  test('disableSigning alone stops the transport signing too', async () => {
    const relay = await startRelay();
    relays.push(relay);
    const sk = generateSecretKey();
    const s = make(relay.url, sk);
    await s.ready();
    s.disableSigning();
    await s.put(HOLON, 'notes', { id: 'raw', text: 'local only' });
    await wait(600);
    expect(relay.events().filter((e) => e.pubkey === getPublicKey(sk))).toHaveLength(0);
  }, 30000);

  test('after login the transport is the new key: it re-authenticates and signs as it', async () => {
    const first = generateSecretKey();
    const second = generateSecretKey();
    const relay = await startRelay({ auth: { read: true, write: true, allow: [getPublicKey(first), getPublicKey(second)] } });
    relays.push(relay);
    const s = make(relay.url, first, { auth: true });
    await s.ready();
    await s.put(HOLON, 'notes', { id: 'one', text: 'first key' });
    expect(await waitFor(() => at(relay, 'one').length === 1)).toBe(true);
    expect(relay.auths().some((x) => x.ok && x.pubkey === getPublicKey(first))).toBe(true);

    await s.login(second);
    expect(s._relayTransport.pubkey).toBe(getPublicKey(second));
    await s.put(HOLON, 'notes', { id: 'two', text: 'second key' });
    expect(await waitFor(() => at(relay, 'two').length === 1)).toBe(true);
    expect(at(relay, 'two')[0].pubkey).toBe(getPublicKey(second));
    // The connection the first key authenticated is not reused for the second.
    expect(await waitFor(() => relay.auths().some((x) => x.ok && x.pubkey === getPublicKey(second)))).toBe(true);
    const order = relay.auths().filter((x) => x.ok).map((x) => x.pubkey);
    expect(order.lastIndexOf(getPublicKey(first))).toBeLessThan(order.indexOf(getPublicKey(second)));

    // A write the transport signs itself (no signer in the way) is the new key's too.
    await s.put(HOLON, 'notes', { id: 'three', text: 'transport-signed' }, null, { _skipSign: true });
    expect(await waitFor(() => at(relay, 'three').length === 1)).toBe(true);
    expect(at(relay, 'three')[0].pubkey).toBe(getPublicKey(second));
  }, 30000);

  test('a live subscription survives the identity change', async () => {
    const first = generateSecretKey();
    const second = generateSecretKey();
    const writerSk = generateSecretKey();
    const allow = [first, second, writerSk].map(getPublicKey);
    const relay = await startRelay({ auth: { read: true, write: true, allow } });
    relays.push(relay);
    const reader = make(relay.url, first, { auth: true });
    const writer = make(relay.url, writerSk, { auth: true });
    await Promise.all([reader.ready(), writer.ready()]);

    const seen = [];
    const sub = await reader.subscribe(HOLON, 'live', (item) => { if (item) seen.push(item.id); });
    await writer.put(HOLON, 'live', { id: 'a', n: 1 });
    expect(await waitFor(() => seen.includes('a'))).toBe(true);

    await reader.login(second);
    await writer.put(HOLON, 'live', { id: 'b', n: 2 });
    expect(await waitFor(() => seen.includes('b'), 12000)).toBe(true);
    sub.unsubscribe();
  }, 40000);
});
