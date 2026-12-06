/**
 * The two rules of rnostr — the community relay of an Open Belfry
 * (https://openbelfry.org, `infra/relay/rnostr.toml`) — that a client written
 * against strfry does not meet by accident:
 *
 *   - up to 0.4.9 an addressable event is filed under its `d` tag only when
 *     that tag is `tags[0]` (`db/src/key.rs`, `encode_replace_key`);
 *   - a filter's `limit` is clamped to `limitation.max_limit` (300 on a
 *     belfry) without a word, and a filter with none gets it
 *     (`relay/src/message.rs`).
 *
 * `spike/mini-relay.js` plays both (`dTagFirstOnly`, `maxLimit`).
 *
 * And the one about who may use it: any key may AUTH, but only a key on
 * `pubkey_whitelist` (the active passes) reads or writes; another is told
 * `restricted: pubkey not in whitelist` until an admin lets it in
 * (`auth.whitelist`, `admit`).
 */
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { eventTemplate, generateSecretKey, getPublicKey, signEvent, HOLOSPHERE_KIND } from '../nostr-events.js';

const APP = 'relay-belfry-test';
const HOLON = 'belfry-test-holon';
const CAP = 20;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, timeout = 15000, step = 50) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await pred()) return true; await wait(step); }
  return false;
}
const size = (v) => (Array.isArray(v) ? v.length : Object.keys(v ?? {}).length);

describe('a relay with rnostr’s rules (a belfry’s community relay)', () => {
  const relays = [];
  const spheres = [];
  const relayWith = async (opts) => { const r = await startRelay(opts); relays.push(r); return r; };
  const make = (relay, nostr = {}, sk = generateSecretKey()) => {
    const s = new HoloSphere({
      appName: APP, privateKey: sk, relays: [relay.url],
      store: { adapter: 'memory' }, nostr: { syncTimeoutMs: 3000, freshnessMs: 0, grants: false, ...nostr },
    });
    spheres.push(s);
    return s;
  };
  const records = (relay) => relay.events().filter((e) => e.kind === HOLOSPHERE_KIND).length;
  const write = async (sphere, lens, prefix, n) => {
    for (let i = 0; i < n; i++) await sphere.put(HOLON, lens, { id: `${prefix}${i}`, text: `${prefix} ${i}` });
  };
  /**
   * `n` records straight onto the relay, five to a second from `from` on. A
   * walk pages by `until` at one-second resolution, so a single second must
   * not hold more than the cap (the limit `backfill` documents).
   */
  const seed = async (relay, prefix, n, from) => {
    const { SimplePool } = await import('nostr-tools/pool');
    const pool = new SimplePool();
    const sk = generateSecretKey();
    for (let i = 0; i < n; i++) {
      const item = { id: `${prefix}${i}`, text: `${prefix} ${i}` };
      const ev = signEvent(eventTemplate({ holon: HOLON, lens: 'notes', item, created_at: from + Math.floor(i / 5), extraTags: [['n', APP]] }), sk);
      await Promise.allSettled(pool.publish([relay.url], ev));
    }
    pool.close([relay.url]);
  };
  const now = () => Math.floor(Date.now() / 1000);

  afterAll(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* ignore */ } }
    for (const r of relays.splice(0)) { try { await r.close(); } catch { /* ignore */ } }
    await wait(200);
  }, 30000);

  test('a record’s d tag is tags[0]', () => {
    const t = eventTemplate({ holon: HOLON, lens: 'notes', item: { id: 'n1' }, extraTags: [['n', APP]] });
    expect(t.tags[0]).toEqual(['d', `${HOLON}/notes/n1`]);
    expect(t.tags).toEqual(expect.arrayContaining([['h', HOLON], ['l', 'notes'], ['n', APP]]));
  });

  test('records keep their own address where d is read from tags[0] alone', async () => {
    const relay = await relayWith({ dTagFirstOnly: true });
    const writer = make(relay);
    await writer.ready();
    await write(writer, 'notes', 'n', 5);
    await write(writer, 'tasks', 't', 3);
    expect(await waitFor(() => records(relay) >= 8)).toBe(true);
    await wait(300);
    expect(records(relay)).toBe(8); // not one: nothing replaced anything

    const reader = make(relay);
    await reader.ready();
    expect(await waitFor(async () => size(await reader.getAll(HOLON, 'notes')) === 5)).toBe(true);
    expect(await waitFor(async () => size(await reader.getAll(HOLON, 'tasks')) === 3)).toBe(true);
  }, 60000);

  test('a cold read walks the whole history past the relay’s cap', async () => {
    const relay = await relayWith({ maxLimit: CAP });
    await seed(relay, 'n', CAP * 2 + 5, now() - 100);
    expect(await waitFor(() => records(relay) >= CAP * 2 + 5)).toBe(true);

    const reader = make(relay);
    await reader.ready();
    expect(await waitFor(async () => size(await reader.getAll(HOLON, 'notes')) === CAP * 2 + 5)).toBe(true);
    // The walk settled there: it is not a count on its way up to something else.
    await wait(500);
    expect(size(await reader.getAll(HOLON, 'notes'))).toBe(CAP * 2 + 5);
  }, 60000);

  test('a catch-up larger than the cap loses nothing', async () => {
    const relay = await relayWith({ maxLimit: CAP });
    await seed(relay, 'a', 3, now() - 300);
    expect(await waitFor(() => records(relay) >= 3)).toBe(true);

    const reader = make(relay);
    await reader.ready();
    expect(await waitFor(async () => size(await reader.getAll(HOLON, 'notes')) === 3)).toBe(true);

    // The cursor is set; what comes now arrives by catch-up, in one answer
    // the relay cuts to its newest CAP.
    await seed(relay, 'b', CAP * 2 + 5, now() - 20);
    expect(await waitFor(() => records(relay) >= CAP * 2 + 8)).toBe(true);
    expect(await waitFor(async () => size(await reader.getAll(HOLON, 'notes')) === CAP * 2 + 8)).toBe(true);
  }, 60000);

  test('what a key writes before it is let in goes out once it is', async () => {
    const sk = generateSecretKey();
    const relay = await relayWith({ auth: { whitelist: [] } });
    const writer = make(relay, { auth: true }, sk);
    await writer.ready();
    await write(writer, 'notes', 'n', 3);
    await wait(1500);
    expect(records(relay)).toBe(0);
    expect((await writer.getOutbox()).length).toBe(3); // held, not dropped

    relay.admit(getPublicKey(sk));
    await writer.flushOutbox();
    expect(await waitFor(() => records(relay) === 3)).toBe(true);
    expect(await waitFor(async () => (await writer.getOutbox()).length === 0)).toBe(true);
  }, 60000);
});
