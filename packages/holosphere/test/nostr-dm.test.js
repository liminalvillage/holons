/**
 * NIP-17 DMs over the active relay set.
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { generateSecretKey, getPublicKey } from '../nostr-events.js';
import { finalizeEvent, getEventHash } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import { sendDirectMessage, subscribeDirectMessages, unwrapDirectMessage, wrapDirectMessage, GIFT_WRAP_KIND, SEAL_KIND, DM_KIND } from '../nostr-dm.js';

const APP = 'dm-test';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(fn, { timeout = 8000, step = 100 } = {}) {
  const until = Date.now() + timeout;
  for (;;) { const v = await fn(); if (v || Date.now() > until) return v; await wait(step); }
}
describe('NIP-17 direct messages', () => {
  let relay;
  const dirs = [];
  const spheres = [];
  beforeAll(async () => { relay = await startRelay(); });
  afterAll(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* closed */ } }
    await relay.close();
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
  });

  test('gift-wrapped on the relay, readable only by the recipient, sender authenticated by the seal', async () => {
    const aliceSk = generateSecretKey();
    const bobSk = generateSecretKey();
    const alice = new HoloSphere({ appName: APP, privateKey: aliceSk, nostr: { relays: [relay.url], syncTimeoutMs: 1000 }, store: { adapter: 'memory' } });
    const bob = new HoloSphere({ appName: APP, privateKey: bobSk, store: { adapter: 'memory' } });
    spheres.push(alice, bob);
    await bob.enableSigning({ relays: [relay.url], shadow: true });

    const got = [];
    const close = subscribeDirectMessages(bob, bobSk, (m) => got.push(m));
    await wait(200);
    expect(await sendDirectMessage(alice, { privateKey: aliceSk, recipientPubkey: getPublicKey(bobSk), content: 'hello bob', subject: 'hi' })).toBe(true);

    const m = await eventually(() => got[0]);
    expect(m.content).toBe('hello bob');
    expect(m.sender).toBe(getPublicKey(aliceSk));
    expect(m.subject).toBe('hi');
    close();

    const onRelay = relay.events().filter((e) => e.kind === GIFT_WRAP_KIND);
    expect(onRelay).toHaveLength(1);
    expect(onRelay[0].pubkey).not.toBe(getPublicKey(aliceSk)); // throwaway wrap key
    expect(onRelay[0].content).not.toContain('hello');
    expect(await unwrapDirectMessage(onRelay[0], generateSecretKey())).toBeNull(); // strangers cannot read it
  }, 20000);
});

// The seal is what authenticates a NIP-17 message: the rumor inside is
// unsigned, so its `pubkey` is only as good as the seal that carries it.
describe('NIP-17 unwrap: the sender is the seal\'s author', () => {
  const bytes = (sk) => (typeof sk === 'string' ? Buffer.from(sk, 'hex') : sk);
  const now = () => Math.floor(Date.now() / 1000);

  /** A gift wrap for `recipientPub`: `rumor` sealed by `sealSk`, optionally with a broken seal signature. */
  function forge({ rumor, sealSk, recipientPub, breakSeal = false, sealKind = SEAL_KIND }) {
    const r = { created_at: now(), tags: [['p', recipientPub]], ...rumor };
    r.id = getEventHash(r);
    let seal = finalizeEvent({
      kind: sealKind, created_at: now(), tags: [],
      content: nip44.encrypt(JSON.stringify(r), nip44.utils.getConversationKey(bytes(sealSk), recipientPub)),
    }, bytes(sealSk));
    if (breakSeal) seal = { ...seal, sig: seal.sig.slice(0, -2) + (seal.sig.endsWith('00') ? '01' : '00') };
    const eph = bytes(generateSecretKey());
    return finalizeEvent({
      kind: GIFT_WRAP_KIND, created_at: now(), tags: [['p', recipientPub]],
      content: nip44.encrypt(JSON.stringify(seal), nip44.utils.getConversationKey(eph, recipientPub)),
    }, eph);
  }

  test('an honest wrap opens and names its sender', async () => {
    const aliceSk = generateSecretKey();
    const bobSk = generateSecretKey();
    const wrap = await wrapDirectMessage({ senderPrivateKey: aliceSk, recipientPubkey: getPublicKey(bobSk), content: 'hi', subject: 's' });
    const m = await unwrapDirectMessage(wrap, bobSk);
    expect(m).toMatchObject({ content: 'hi', sender: getPublicKey(aliceSk), subject: 's' });
  });

  test('a rumor claiming another key than its seal\'s is refused', async () => {
    const bobSk = generateSecretKey();
    const bobPub = getPublicKey(bobSk);
    const malloryBk = generateSecretKey();
    // Mallory seals with her own key a rumor that says Bob wrote it to himself.
    const asBob = forge({ rumor: { kind: DM_KIND, pubkey: bobPub, content: 'forged' }, sealSk: malloryBk, recipientPub: bobPub });
    expect(await unwrapDirectMessage(asBob, bobSk)).toBeNull();
    // …or that some third party did.
    const asCarol = forge({ rumor: { kind: DM_KIND, pubkey: getPublicKey(generateSecretKey()), content: 'forged' }, sealSk: malloryBk, recipientPub: bobPub });
    expect(await unwrapDirectMessage(asCarol, bobSk)).toBeNull();
  });

  test('a seal with a bad signature, or of another kind, is refused', async () => {
    const bobSk = generateSecretKey();
    const bobPub = getPublicKey(bobSk);
    const malloryBk = generateSecretKey();
    const rumor = { kind: DM_KIND, pubkey: getPublicKey(malloryBk), content: 'x' };
    expect(await unwrapDirectMessage(forge({ rumor, sealSk: malloryBk, recipientPub: bobPub, breakSeal: true }), bobSk)).toBeNull();
    expect(await unwrapDirectMessage(forge({ rumor, sealSk: malloryBk, recipientPub: bobPub, sealKind: 1 }), bobSk)).toBeNull();
    // The same rumor under a sound seal opens: the refusals above are the checks, not the fixture.
    expect((await unwrapDirectMessage(forge({ rumor, sealSk: malloryBk, recipientPub: bobPub }), bobSk)).sender).toBe(getPublicKey(malloryBk));
  });
});
