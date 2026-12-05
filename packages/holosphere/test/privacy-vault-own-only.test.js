// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The keyring takes keys from this identity's OWN vault records only — the
 * ones it signed and sealed to itself. A record under `_vault` that anybody
 * else wrote (a plaintext `{ keys: [...] }` from a key the holon never
 * seated, say) is a claim about a lock, never a source of keys: installing
 * it would make this instance seal its next writes under a key the stranger
 * chose, and hand that key on to every reader it grants.
 */
import HoloSphere from '../holosphere.js';
import { generateSecretKey, getPublicKey, buildEvent } from '../nostr-events.js';
import { generateKey, kidOf, isSealed } from '../store/sealed.js';
import { copyId } from '../privacy.js';

const HOLON = '89283082803ffff';
const LENS = 'quests';
const scope = { holon: HOLON, lens: LENS };
const hex = (k) => Buffer.from(k).toString('hex');
const now = () => Math.floor(Date.now() / 1000);

describe('privacy: keys come from own vault records only', () => {
  const spheres = [];
  afterAll(async () => {
    for (const s of spheres) {
      try { s.disableSigning(); } catch { /* ignore */ }
      try { await s.close(); } catch { /* ignore */ }
    }
  });

  /** A stranger's plaintext record at `<holon>/_vault/<id>`, as a relay would deliver it. */
  function strangerVault(sphere, holon, id, body, at = now() + 5) {
    const sk = generateSecretKey();
    const key = hex(generateKey());
    const evt = buildEvent({ holon, lens: '_vault', sk, created_at: at, item: { id, ...body, keys: [{ kid: kidOf(key), key }] } });
    expect(sphere.store.apply(evt, { origin: 'remote' }).applied).toBe(true);
    return { key, kid: kidOf(key) };
  }

  test('a stranger\'s plaintext vault does not replace the key a locked lens is sealed under', async () => {
    const sk = generateSecretKey();
    const pub = getPublicKey(sk);
    const owner = new HoloSphere({ appName: 'vault-own-only-a', privateKey: sk, store: { adapter: 'memory' } });
    spheres.push(owner);
    await owner.enableSigning({ relays: [], enforce: 'membership' });
    await owner.foundHolon(HOLON, { at: now() - 100 });
    await owner.privacy.lock(scope);
    await owner.put(HOLON, LENS, { id: 's0', title: 'sealed under the real key' });
    const realKid = JSON.parse(owner.store.getEvents(HOLON, LENS, 's0')[0].content).kid;

    const planted = strangerVault(owner, HOLON, LENS, { scope });

    await owner.put(HOLON, LENS, { id: 's1', title: 'written after the stranger\'s record' });
    const mine = owner.store.getEvents(HOLON, LENS, 's1').filter((e) => e.pubkey === pub);
    const payload = JSON.parse(mine[0].content);
    expect(isSealed(payload)).toBe(true);
    expect(payload.kid).not.toBe(planted.kid);
    expect(payload.kid).toBe(realKid);
    expect(owner.privacy._debug().keys.some((k) => k.endsWith(`|${planted.kid}`))).toBe(false);
  }, 30000);

  test('a stranger\'s plaintext vault names no owner and hands over no key', async () => {
    const sphere = new HoloSphere({ appName: 'vault-own-only-b', privateKey: generateSecretKey(), store: { adapter: 'memory' } });
    spheres.push(sphere);
    await sphere.ready();
    await sphere.privacy.ensureKeys(HOLON, LENS);   // arms the vault watcher, as any read of the lens does

    // The record's own `scope` field aims at another lens than its address.
    const planted = strangerVault(sphere, HOLON, 'notes', { scope });

    expect(sphere.privacy.owned(scope)).toBe(false);
    expect(sphere.privacy.holdsKey(scope)).toBe(false);
    expect(sphere.privacy._debug().keys.some((k) => k.endsWith(`|${planted.kid}`))).toBe(false);
  }, 30000);

  test('a stranger\'s record at a grant-copy address in our own holon is not a received grant', async () => {
    const sk = generateSecretKey();
    const me = getPublicKey(sk);
    const sphere = new HoloSphere({ appName: 'vault-own-only-c', privateKey: sk, store: { adapter: 'memory' } });
    spheres.push(sphere);
    await sphere.ready();
    await sphere.privacy.ensureKeys(HOLON, LENS);   // watches our own holon for grant copies

    const planted = strangerVault(sphere, me, copyId(scope), { scope });

    expect(sphere.privacy.holdsKey(scope)).toBe(false);
    expect(sphere.privacy._debug().copies).toHaveLength(0);
    expect(sphere.privacy._debug().keys.some((k) => k.endsWith(`|${planted.kid}`))).toBe(false);
  }, 30000);
});
