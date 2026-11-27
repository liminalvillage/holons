// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * A remote signer (NIP-46 shape) in place of a private key: the instance
 * never holds the secret, yet writes, tombstones, `_members` ops, logs,
 * NIP-42 AUTH, the self-sealed vault and NIP-17 key grants all work — and
 * interoperate with an instance that holds the same key locally.
 */
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { generateSecretKey, getPublicKey } from '../nostr-events.js';
import { finalizeEvent } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import { isSealed } from '../store/sealed.js';
import { isRemoteSigner, assertRemoteSigner } from '../remote-signer.js';

const APP = 'remote-signer-test';
const H = '-100777';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(fn, { timeout = 8000, step = 100 } = {}) {
  const until = Date.now() + timeout;
  for (;;) { const v = await fn(); if (v || Date.now() > until) return v; await wait(step); }
}

/** What a NIP-46 BunkerSigner looks like to holosphere: async, keyless. */
function remoteSigner(sk) {
  const calls = { sign: [], enc: 0, dec: 0 };
  return {
    calls,
    pubkey: getPublicKey(sk),
    async signEvent(t) { await wait(1); calls.sign.push(t.kind); return finalizeEvent(t, sk); },
    async nip44Encrypt(peer, pt) { await wait(1); calls.enc++; return nip44.encrypt(pt, nip44.utils.getConversationKey(sk, peer)); },
    async nip44Decrypt(peer, ct) { await wait(1); calls.dec++; return nip44.decrypt(ct, nip44.utils.getConversationKey(sk, peer)); },
  };
}

describe('remote signer', () => {
  let relay;
  const spheres = [];
  const sphere = (cfg) => {
    const s = new HoloSphere({ appName: APP, ...cfg, nostr: { relays: [relay.url], syncTimeoutMs: 1500, ...(cfg.nostr || {}) }, store: { adapter: 'memory' } });
    spheres.push(s);
    return s;
  };
  beforeAll(async () => { relay = await startRelay(); });
  afterAll(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* closed */ } }
    await relay.close();
    await wait(200);
    for (const h of (typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [])) {
      if (h?.constructor?.name === 'Socket' && typeof h.unref === 'function') h.unref();
    }
  }, 30000);

  test('shape checks', () => {
    const sk = generateSecretKey();
    expect(isRemoteSigner(remoteSigner(sk))).toBe(true);
    expect(isRemoteSigner(sk)).toBe(false);
    expect(() => assertRemoteSigner({ pubkey: 'x', signEvent() {} })).toThrow();
    expect(() => new HoloSphere({ appName: APP, signer: { pubkey: getPublicKey(sk), signEvent() {} } })).toThrow(/nip44Encrypt/);
  });

  test('writes, deletes, members, logs, vault and grants without the key', async () => {
    const ownerSk = generateSecretKey();
    const ownerPub = getPublicKey(ownerSk);
    const partnerSk = generateSecretKey();
    const partnerPub = getPublicKey(partnerSk);
    const rs = remoteSigner(ownerSk);

    const owner = sphere({ signer: rs });
    await owner.ready();
    expect(owner._privateKey).toBeNull();
    expect(owner.currentPubkey).toBe(ownerPub);

    await owner.foundHolon(H);
    await owner.put(H, 'quests', { id: 'q1', title: 'alpha' });
    await owner.put(H, 'quests', { id: 'q2', title: 'beta' });
    expect((await owner.get(H, 'quests', 'q1')).title).toBe('alpha');
    await owner.addMember(H, partnerPub, 'member');
    expect((await owner.getMembers(H)).get(partnerPub)).toBe('member');

    owner.registerAppendLens('claims');
    const entry = await owner.append(H, 'claims', { amount: 3 });
    expect(entry.pubkey).toBe(ownerPub);

    await owner.privacy.lock({ holon: H, lens: 'quests', item: 'q1' });
    await owner.delete(H, 'quests', 'q2');
    expect(await owner.get(H, 'quests', 'q2')).toBeNull();
    expect(rs.calls.sign).toEqual(expect.arrayContaining([30078, 1808]));
    expect(rs.calls.enc).toBeGreaterThan(0); // the vault is self-sealed through the signer

    await eventually(() => relay.events().some((e) => e.kind === 30078 && e.tags.some((t) => t[0] === 'd' && t[1] === `${H}/quests/q1`) && isSealed(JSON.parse(e.content))));
    for (const e of relay.events().filter((x) => x.kind === 30078 || x.kind === 1808)) expect(e.pubkey).toBe(ownerPub);

    // The same identity holding its key locally opens the remotely sealed vault…
    const local = sphere({ privateKey: ownerSk });
    await local.ready();
    expect(await eventually(async () => (await local.get(H, 'quests', 'q1'))?.title)).toBe('alpha');
    // …and a second remote device opens it through the signer.
    const rs2 = remoteSigner(ownerSk);
    const second = sphere({ signer: rs2 });
    await second.ready();
    expect(await eventually(async () => (await second.get(H, 'quests', 'q1'))?.title)).toBe('alpha');
    expect(rs2.calls.dec).toBeGreaterThan(0);

    // A grant sent through the signer (NIP-17: seal signed remotely) opens for a local-key partner.
    const partner = sphere({ privateKey: partnerSk });
    await partner.ready();
    partner.privacy.startGrants?.();
    const g = await owner.privacy.grant({ holon: H, lens: 'quests', item: 'q1' }, partnerPub);
    expect(g.sent).toEqual([partnerPub]);
    expect(rs.calls.sign).toContain(13);
    expect(await eventually(async () => (await partner.get(H, 'quests', 'q1'))?.title)).toBe('alpha');

    // And the other way: a grant to the remote identity is unwrapped through the signer.
    const H2 = '-100778';
    await partner.foundHolon(H2);
    await partner.put(H2, 'notes', { id: 'n1', title: 'secret' });
    await partner.privacy.lock({ holon: H2, lens: 'notes' });
    owner.privacy.startGrants?.();
    const g2 = await partner.privacy.grant({ holon: H2, lens: 'notes' }, ownerPub);
    expect(g2.sent).toEqual([ownerPub]);
    expect(await eventually(async () => (await owner.get(H2, 'notes', 'n1'))?.title)).toBe('secret');
  }, 40000);

  test('NIP-42 AUTH is answered by the remote signer', async () => {
    const sk = generateSecretKey();
    const authRelay = await startRelay({ auth: { read: true, write: true, allow: [getPublicKey(sk)] } });
    try {
      const rs = remoteSigner(sk);
      const s = new HoloSphere({
        appName: APP, signer: rs, relays: [authRelay.url], store: { adapter: 'memory' },
        nostr: { syncTimeoutMs: 1500, auth: true, projections: [], reverseSync: false },
      });
      spheres.push(s);
      await s.ready();
      await s.put('org', 'quests', { id: 'q1', title: 'Members only' });
      expect(await eventually(() => authRelay.count() >= 1)).toBe(true);
      expect(rs.calls.sign).toContain(22242);
      expect(authRelay.auths().some((x) => x.ok && x.pubkey === getPublicKey(sk))).toBe(true);
    } finally {
      await authRelay.close();
    }
  }, 30000);
});
