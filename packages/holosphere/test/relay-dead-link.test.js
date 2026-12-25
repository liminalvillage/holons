// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * A connection can die without a word: a laptop sleeps, a phone changes
 * network, and the socket still reads "open" while nothing crosses it. A
 * screen on such a connection used to show what it last heard until someone
 * reloaded the page. These specs put a proxy between a screen and its relays
 * that can go silent (frames vanish, no close event) or go away (connections
 * refused), and hold the transport to noticing and recovering by itself.
 */
import { WebSocket, WebSocketServer } from 'ws';
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { generateSecretKey, signEvent } from '../nostr-events.js';

const APP = 'dead-link-test';
const HOLON = 'dead-link-hub';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, timeout = 8000, step = 25) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await pred()) return true; await wait(step); }
  return false;
}

/** A WebSocket proxy in front of a relay that can go silent or go away. */
async function startProxy(target) {
  const links = new Set();
  let server;
  let port = 0;
  let accepted = 0;
  const listen = () => new Promise((resolve) => {
    server = new WebSocketServer({ port, host: '127.0.0.1' }, () => { port = server.address().port; resolve(); });
    server.on('connection', (down) => {
      accepted++;
      const up = new WebSocket(target);
      const link = { down, silent: false };
      const early = [];
      links.add(link);
      down.on('message', (m) => {
        if (link.silent) return;
        if (up.readyState === WebSocket.OPEN) up.send(m.toString()); else early.push(m.toString());
      });
      up.on('open', () => { for (const m of early.splice(0)) up.send(m); });
      up.on('message', (m) => { if (!link.silent && down.readyState === WebSocket.OPEN) down.send(m.toString()); });
      down.on('close', () => { links.delete(link); up.close(); });
      down.on('error', () => {});
      up.on('error', () => {});
    });
  });
  await listen();
  return {
    url: `ws://127.0.0.1:${port}`,
    /** Connections open now / ever accepted. */
    connections: () => links.size,
    accepted: () => accepted,
    /** The connections open now carry nothing more; new ones work. */
    goSilent: () => { for (const l of links) l.silent = true; },
    /** Drop every connection and refuse new ones until `comeBack`. */
    goAway: () => new Promise((resolve) => {
      server.close(() => resolve());
      for (const l of links) l.down.terminate();
    }),
    comeBack: listen,
    close: () => new Promise((resolve) => {
      for (const l of links) l.down.terminate();
      server.close(() => resolve());
      setTimeout(resolve, 1000).unref?.();
    }),
  };
}

describe('a relay connection that dies', () => {
  const spheres = [];
  const servers = [];
  const track = async (s) => { const v = await s; servers.push(v); return v; };
  const make = async (relays, nostr = {}) => {
    const s = new HoloSphere({
      appName: APP, privateKey: generateSecretKey(), relays, store: { adapter: 'memory' },
      nostr: { syncTimeoutMs: 1500, freshnessMs: 0, grants: false, heartbeatMs: 0, probeTimeoutMs: 400, ...nostr },
    });
    spheres.push(s);
    await s.ready();
    return s;
  };
  /** A screen showing HOLON's quests: what its subscription was told. */
  const watchQuests = async (s) => {
    const shown = new Set();
    await s.subscribe(HOLON, 'quests', (q) => { if (q?.id) shown.add(q.id); });
    return shown;
  };

  afterEach(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* ignore */ } }
    for (const s of servers.splice(0).reverse()) { try { await s.close(); } catch { /* ignore */ } }
  }, 30000);

  test('the heartbeat notices a silent connection and the missed update arrives by itself', async () => {
    const relay = await track(startRelay());
    const proxy = await track(startProxy(relay.url));
    const phone = await make([relay.url]);
    const screen = await make([proxy.url], { heartbeatMs: 300 });
    const shown = await watchQuests(screen);
    await phone.put(HOLON, 'quests', { id: 'before', title: 'Before' });
    expect(await waitFor(() => shown.has('before'))).toBe(true);

    proxy.goSilent();
    await phone.put(HOLON, 'quests', { id: 'during', title: 'During' });
    expect(await waitFor(() => shown.has('during'))).toBe(true);

    // Live again, not just caught up once.
    await phone.put(HOLON, 'quests', { id: 'after', title: 'After' });
    expect(await waitFor(() => shown.has('after'), 3000)).toBe(true);
    expect(proxy.connections()).toBe(1);
  }, 30000);

  test('coming back to the tab (resync) replaces a silent connection at once', async () => {
    const relay = await track(startRelay());
    const proxy = await track(startProxy(relay.url));
    const phone = await make([relay.url]);
    const screen = await make([proxy.url]);               // no heartbeat: only the wake
    const shown = await watchQuests(screen);
    expect(await waitFor(() => relay.openSubs() === 1)).toBe(true);

    proxy.goSilent();
    await phone.put(HOLON, 'quests', { id: 'asleep', title: 'While asleep' });
    await wait(300);
    expect(shown.has('asleep')).toBe(false);

    await screen._relayTransport.resync();
    expect(await waitFor(() => shown.has('asleep'), 2000)).toBe(true);
    await phone.put(HOLON, 'quests', { id: 'awake', title: 'Awake' });
    expect(await waitFor(() => shown.has('awake'), 3000)).toBe(true);
  }, 30000);

  test('a healthy connection is kept: neither the heartbeat nor a wake reconnects it', async () => {
    const relay = await track(startRelay());
    const proxy = await track(startProxy(relay.url));
    const screen = await make([proxy.url], { heartbeatMs: 100 });
    await watchQuests(screen);
    expect(await waitFor(() => relay.openSubs() === 1)).toBe(true);
    const before = proxy.accepted();
    await wait(700);
    await screen._relayTransport.resync();
    await wait(200);
    expect(proxy.accepted()).toBe(before);
    expect(relay.openSubs()).toBe(1);                     // probes leave nothing open
  }, 30000);

  test('a relay that refuses a reconnect gets its live REQ back once it returns', async () => {
    const [a, b] = [await track(startRelay()), await track(startRelay())];
    const proxy = await track(startProxy(a.url));
    const screen = await make([proxy.url, b.url], { reopenBackoffMs: [200] });
    const shown = await watchQuests(screen);
    expect(await waitFor(() => a.openSubs() === 1 && b.openSubs() === 1)).toBe(true);

    await proxy.goAway();
    await wait(900);                                      // several refused attempts
    expect(b.openSubs()).toBe(1);                         // the other relay is not disturbed
    // Written to the relay we cannot reach, and only there.
    const phone = await make([a.url]);
    await phone.put(HOLON, 'quests', { id: 'missed', title: 'Missed' });
    await proxy.comeBack();

    expect(await waitFor(() => a.openSubs() === 1)).toBe(true);
    expect(await waitFor(() => shown.has('missed'))).toBe(true);
    await phone.put(HOLON, 'quests', { id: 'live', title: 'Live' });
    expect(await waitFor(() => shown.has('live'), 3000)).toBe(true);
  }, 30000);

  test('a raw listener hears a back-dated event sent during the outage', async () => {
    // A gift wrap (NIP-59) carries a created_at days in the past: resuming a
    // REQ "after what was last seen" would never ask for it.
    const relay = await track(startRelay());
    const proxy = await track(startProxy(relay.url));
    const screen = await make([proxy.url], { reopenBackoffMs: [200] });
    const heard = [];
    screen._relayTransport.subscribeRaw({ kinds: [1059] }, (e) => heard.push(e.id));
    const sender = await make([relay.url]);
    const now = Math.floor(Date.now() / 1000);
    const wrap = (at) => signEvent({ kind: 1059, created_at: at, tags: [], content: 'x' }, generateSecretKey());
    const [first, late] = [wrap(now), wrap(now - 86400)];
    expect(await waitFor(() => relay.openSubs() === 1)).toBe(true);
    sender._relayTransport.publishEvents([first]);
    expect(await waitFor(() => heard.includes(first.id))).toBe(true);

    await proxy.goAway();
    sender._relayTransport.publishEvents([late]);
    expect(await waitFor(() => relay.events().some((e) => e.id === late.id))).toBe(true);
    await proxy.comeBack();
    expect(await waitFor(() => heard.includes(late.id))).toBe(true);
    expect(heard.filter((id) => id === first.id)).toHaveLength(1);   // not replayed
  }, 30000);
});
