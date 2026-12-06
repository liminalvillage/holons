// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The holon-wide scope (`{ holon, lens: '*' }`): one vault seals every
 * privatizable lens of a holon; the machinery stays plain. With the
 * `sealByDefault` policy (an organisation edition) a write that finds no
 * scope to seal it under is refused rather than sent in the clear. The
 * `publication` policy turns federation and scalespace fan-out off.
 */
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { generateSecretKey, getPublicKey } from '../nostr-events.js';
import { isSealed } from '../store/sealed.js';
import { isLocked } from '../store/index.js';
import { HOLON_SCOPE } from '../privacy.js';
import { publicationAllows } from '../federation.js';
import { testSphere, cleanupTestEnv } from './helpers/testenv.js';

const H = '-100888';
const ALL = { holon: H, lens: HOLON_SCOPE };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(fn, { timeout = 8000, step = 100 } = {}) {
  const until = Date.now() + timeout;
  for (;;) { const v = await fn(); if (v || Date.now() > until) return v; await wait(step); }
}
const sealedAt = (holo, holon, lens, id) => isSealed(JSON.parse(holo.store.getEvents(holon, lens, id)[0].content));

afterAll(cleanupTestEnv);

describe('privacy: the holon-wide scope', () => {
  test('one lock seals every privatizable lens — existing records and new ones — and leaves the machinery plain', async () => {
    const holo = await testSphere('holon-scope-1');
    await holo.ready();
    await holo.put(H, 'quests', { id: 'q0', title: 'before the seal' });
    await holo.put(H, 'roles', { id: 'r0', title: 'treasurer' });
    await holo.put(H, 'settings', { id: H, name: 'Acme coop' });

    const r = await holo.privacy.lock(ALL);
    expect(r.rewritten).toBe(2);
    expect(holo.privacy.lockedScopes(H)).toEqual({ [HOLON_SCOPE]: { locked: true, items: [] } });
    for (const [lens, id] of [['quests', 'q0'], ['roles', 'r0']]) {
      expect(holo.isPrivate(H, lens, id)).toBe(true);
      expect(sealedAt(holo, H, lens, id)).toBe(true);
    }
    // A lens nobody wrote yet is covered too.
    await holo.put(H, 'expenses', { id: 'e1', amount: 12 });
    expect(sealedAt(holo, H, 'expenses', 'e1')).toBe(true);
    expect((await holo.get(H, 'expenses', 'e1'))?.amount).toBe(12);
    expect((await holo.get(H, 'quests', 'q0'))?.title).toBe('before the seal');

    // The machinery cannot be private: settings stays readable plaintext.
    expect(holo.isPrivate(H, 'settings')).toBe(false);
    expect(holo.store.getEvents(H, 'settings', H)[0].content).toContain('Acme coop');
    // Another holon is untouched.
    await holo.put('-1', 'quests', { id: 'x', title: 'public elsewhere' });
    expect(sealedAt(holo, '-1', 'quests', 'x')).toBe(false);
  });

  test('a lens vault of its own governs first; unlocking the holon scope rewrites the rest in the clear', async () => {
    const holo = await testSphere('holon-scope-2');
    await holo.ready();
    await holo.privacy.lock({ holon: H, lens: 'payroll' });
    await holo.privacy.lock(ALL);
    await holo.put(H, 'payroll', { id: 'p1', amount: 1 });
    await holo.put(H, 'quests', { id: 'q1', title: 't' });
    expect(holo.privacy.scopeOf(H, 'payroll', 'p1')).toEqual({ holon: H, lens: 'payroll' });
    expect(holo.privacy.scopeOf(H, 'quests', 'q1')).toEqual(ALL);
    const k = (lens, id) => JSON.parse(holo.store.getEvents(H, lens, id)[0].content).kid;
    expect(k('payroll', 'p1')).not.toBe(k('quests', 'q1'));

    const u = await holo.privacy.unlock(ALL);
    expect(u.rewritten).toBe(1);   // quests only: payroll keeps its own vault
    expect(sealedAt(holo, H, 'quests', 'q1')).toBe(false);
    expect(sealedAt(holo, H, 'payroll', 'p1')).toBe(true);
  });

  test('sealByDefault refuses a plaintext write to an unsealed holon and lets the machinery through', async () => {
    const holo = new HoloSphere({ appName: 'holon-scope-3', privateKey: generateSecretKey(), store: { adapter: 'memory' }, privacy: { sealByDefault: true } });
    await holo.ready();
    expect(holo.privacy.requiresSeal(H, 'quests')).toBe(true);
    expect(holo.privacy.requiresSeal(H, 'settings')).toBe(false);
    expect(holo.privacy.requiresSeal(null, 'holons_registry')).toBe(false);
    await expect(holo.put(H, 'quests', { id: 'q1', title: 'leak?' })).rejects.toThrow(/not sealed/);
    expect(holo.store.get(H, 'quests', 'q1')).toBeFalsy();
    await holo.put(H, 'settings', { id: H, name: 'ok' });
    await holo.putGlobal('holons_registry', { id: H, name: 'ok' });
    await holo.privacy.lock(ALL);
    await holo.put(H, 'quests', { id: 'q1', title: 'sealed now' });
    expect(sealedAt(holo, H, 'quests', 'q1')).toBe(true);
    // A delete still goes through (a tombstone says nothing but "gone").
    await holo.delete(H, 'quests', 'q1');
    // A predicate narrows the policy.
    const narrow = new HoloSphere({ appName: 'holon-scope-3b', privateKey: generateSecretKey(), store: { adapter: 'memory' }, privacy: { sealByDefault: (_h, lens) => lens === 'payroll' } });
    expect(narrow.privacy.requiresSeal(H, 'payroll')).toBe(true);
    expect(narrow.privacy.requiresSeal(H, 'quests')).toBe(false);
    await holo.close();
    await narrow.close();
  });

  test('publication policy: federation and h3 fan-out off', async () => {
    const holo = new HoloSphere({ appName: 'holon-scope-4', privateKey: generateSecretKey(), store: { adapter: 'memory' }, publication: { federation: false, h3: false } });
    await holo.ready();
    expect(publicationAllows(holo, 'federation')).toBe(false);
    expect(publicationAllows(holo, 'h3')).toBe(false);
    expect(publicationAllows({ config: {} }, 'federation')).toBe(true);
    await expect(holo.federate('a', 'b')).rejects.toThrow(/federation is off/);
    const r = await holo.propagate('a', 'quests', { id: 'q1', title: 't' });
    expect(r).toEqual({ skipped: 'publication policy', lens: 'quests', holon: 'a' });
    expect(await holo.maybeMirrorToHexPartners('a', 'quests', { id: 'q1' })).toBeNull();
    await holo.close();
  });
});

describe('privacy: the holon-wide key travels as one grant', () => {
  let relay;
  const spheres = [];
  const sphere = (sk) => {
    const s = new HoloSphere({ appName: 'holon-scope-grants', privateKey: sk, nostr: { relays: [relay.url], syncTimeoutMs: 1500 }, store: { adapter: 'memory' }, privacy: { sealByDefault: true } });
    spheres.push(s);
    return s;
  };
  beforeAll(async () => { relay = await startRelay(); });
  afterAll(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* closed */ } }
    await relay.close();
  });

  test('a member granted the holon key reads and writes every lens; a stranger sees stubs only', async () => {
    const ownerSk = generateSecretKey();
    const memberSk = generateSecretKey();
    const owner = sphere(ownerSk);
    await owner.ready();
    await owner.foundHolon(H);
    await owner.privacy.lock(ALL);
    await owner.put(H, 'quests', { id: 'q1', title: 'roadmap' });
    await owner.put(H, 'roles', { id: 'r1', title: 'chair' });
    await eventually(() => relay.events().filter((e) => e.tags.some((t) => t[0] === 'l' && (t[1] === 'quests' || t[1] === 'roles'))).length >= 2);
    for (const e of relay.events().filter((e) => e.tags.some((t) => t[0] === 'l' && (t[1] === 'quests' || t[1] === 'roles')))) {
      expect(isSealed(JSON.parse(e.content))).toBe(true);
      expect(e.content).not.toMatch(/roadmap|chair/);
    }

    const member = sphere(memberSk);
    await member.ready();
    expect(await member.getAll(H, 'quests')).toEqual([]);
    expect(isLocked(member.store.get(H, 'quests', 'q1').item)).toBe(true);
    // Not yet keyed: its own write is refused rather than sent in the clear.
    await expect(member.put(H, 'quests', { id: 'q2', title: 'mine' })).rejects.toThrow(/no key|not sealed/);

    const g = await owner.privacy.grant(ALL, getPublicKey(memberSk));
    expect(g.sent).toEqual([getPublicKey(memberSk)]);
    expect(await eventually(async () => (await member.get(H, 'roles', 'r1'))?.title === 'chair')).toBe(true);
    expect((await member.get(H, 'quests', 'q1'))?.title).toBe('roadmap');
    await member.put(H, 'quests', { id: 'q2', title: 'mine' });
    expect(sealedAt(member, H, 'quests', 'q2')).toBe(true);
  }, 30000);

  test('on an open holon a seal nobody here can open does not lock its writers out: lock re-keys it', async () => {
    // A personal holon nobody founded on this relay: every vault claim counts,
    // so another key's seal (or our own we can no longer open) used to leave
    // every write failing with "no key" and every lock with "owned by another key".
    const OPEN = '235000111';
    const scope = { holon: OPEN, lens: HOLON_SCOPE };
    const other = sphere(generateSecretKey());
    await other.ready();
    await other.privacy.lock(scope);
    await eventually(() => relay.events().some((e) => e.tags.some((t) => t[0] === 'd' && t[1].includes(OPEN) && t[1].includes('_vault'))));

    const me = sphere(generateSecretKey());
    await me.ready();
    await me.privacy.ensureKeys(OPEN, 'vouchers');
    expect(await eventually(() => me.privacy.isPrivate(OPEN, 'vouchers'))).toBe(true);
    expect(me.privacy.holdsKey(scope)).toBe(false);
    await expect(me.put(OPEN, 'vouchers', { id: 'v1', unit: 'MEAL' })).rejects.toThrow(/no key/);

    await me.privacy.lock(scope);
    expect(me.privacy.holdsKey(scope)).toBe(true);
    await me.put(OPEN, 'vouchers', { id: 'v1', unit: 'MEAL' });
    expect(sealedAt(me, OPEN, 'vouchers', 'v1')).toBe(true);
    expect((await me.get(OPEN, 'vouchers', 'v1'))?.unit).toBe('MEAL');
  }, 30000);

  test('on a founded holon another member\'s seal still means: ask for the key', async () => {
    const F = '-100999';
    const ownerSk = generateSecretKey();
    const owner = sphere(ownerSk);
    await owner.ready();
    await owner.foundHolon(F);
    await owner.privacy.lock({ holon: F, lens: HOLON_SCOPE });
    const stranger = sphere(generateSecretKey());
    await stranger.ready();
    await stranger.privacy.ensureKeys(F, 'quests');
    await eventually(() => stranger.privacy.isPrivate(F, 'quests'));
    await expect(stranger.privacy.lock({ holon: F, lens: HOLON_SCOPE })).rejects.toThrow(/owned by another key|only a member/);
  }, 30000);
});
