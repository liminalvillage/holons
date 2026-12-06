// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * What a key grant is on the wire. It rides a NIP-59 gift wrap like a private
 * message, but it is not one: a chat app shows the member every kind-14 it
 * unwraps (a belfry's chat does, and so does any NIP-17 client opened with the
 * same key), and a grant's content is a key. So the event inside is NIP-78
 * application data, which such an app skips. Grants sent before that — kind 14
 * with the subject `holons/grant` — are still read.
 */
import HoloSphere from '../holosphere.js';
import { startRelay } from '../spike/mini-relay.js';
import { generateSecretKey, getPublicKey } from '../nostr-events.js';
import { sendDirectMessage, unwrapDirectMessage, wrapDirectMessage, GIFT_WRAP_KIND, DM_KIND } from '../nostr-dm.js';
import { GRANT_KIND, GRANT_SUBJECT, isGrantMessage } from '../privacy.js';

const APP = 'grant-wire-test';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(fn, { timeout = 10000, step = 100 } = {}) {
  const until = Date.now() + timeout;
  for (;;) { const v = await fn(); if (v || Date.now() > until) return v; await wait(step); }
}

describe('a key grant on the wire', () => {
  let relay;
  const spheres = [];
  const sphere = (sk) => {
    const s = new HoloSphere({ appName: APP, privateKey: sk, nostr: { relays: [relay.url], syncTimeoutMs: 1500 }, store: { adapter: 'memory' } });
    spheres.push(s);
    return s;
  };
  beforeAll(async () => { relay = await startRelay(); });
  afterAll(async () => {
    for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* closed */ } }
    await relay.close();
    await wait(200);
  }, 30000);

  test('another kind inside the wrap is not a chat message', async () => {
    const aliceSk = generateSecretKey();
    const bobSk = generateSecretKey();
    const wrap = await wrapDirectMessage({
      senderPrivateKey: aliceSk, recipientPubkey: getPublicKey(bobSk), content: 'not for reading', kind: GRANT_KIND, tags: [['d', 'x/y']],
    });
    expect(wrap.kind).toBe(GIFT_WRAP_KIND);
    expect(await unwrapDirectMessage(wrap, bobSk)).toBeNull(); // what a chat reader asks for
    const m = await unwrapDirectMessage(wrap, bobSk, { kinds: [GRANT_KIND] });
    expect(m).toMatchObject({ content: 'not for reading', sender: getPublicKey(aliceSk), kind: GRANT_KIND });
    expect(m.rumor.tags).toEqual([['d', 'x/y'], ['p', getPublicKey(bobSk)]]);
    // And a chat message stays one.
    const chat = await wrapDirectMessage({ senderPrivateKey: aliceSk, recipientPubkey: getPublicKey(bobSk), content: 'hello', subject: 'hi' });
    expect(await unwrapDirectMessage(chat, bobSk)).toMatchObject({ content: 'hello', subject: 'hi', kind: DM_KIND });
    expect(await unwrapDirectMessage(chat, bobSk, { kinds: [GRANT_KIND] })).toBeNull();
  });

  test('a grant opens the scope and never reads as a chat message; the old form is still accepted', async () => {
    const meSk = generateSecretKey(), mePub = getPublicKey(meSk);
    const friendSk = generateSecretKey(), friendPub = getPublicKey(friendSk);
    const lateSk = generateSecretKey(), latePub = getPublicKey(lateSk);
    const me = sphere(meSk); await me.ready();
    const friend = sphere(friendSk); await friend.ready();
    const late = sphere(lateSk); await late.ready();
    friend.privacy.startGrants?.();
    late.privacy.startGrants?.();

    await me.privacy.lock({ holon: mePub, lens: 'notes' });
    await me.put(mePub, 'notes', { id: 'n1', title: 'private note' });
    const g = await me.privacy.grant({ holon: mePub, lens: 'notes' }, friendPub);
    expect(g.sent).toEqual([friendPub]);
    expect(await eventually(async () => (await friend.get(mePub, 'notes', 'n1'))?.title)).toBe('private note');

    const wraps = relay.events().filter((e) => e.kind === GIFT_WRAP_KIND && e.tags.some((t) => t[0] === 'p' && t[1] === friendPub));
    expect(wraps).toHaveLength(1);
    expect(await unwrapDirectMessage(wraps[0], friendSk)).toBeNull(); // a chat app has nothing to show
    const inside = await unwrapDirectMessage(wraps[0], friendSk, { kinds: [GRANT_KIND, DM_KIND] });
    expect(inside.kind).toBe(GRANT_KIND);
    expect(isGrantMessage(inside)).toBe(true);
    expect(inside.subject).toBeUndefined();

    // The same key, sent as grants used to be: a kind-14 message with a subject.
    expect(isGrantMessage({ kind: DM_KIND, subject: GRANT_SUBJECT })).toBe(true);
    expect(isGrantMessage({ kind: DM_KIND, subject: 'lunch?' })).toBe(false);
    expect((await late.get(mePub, 'notes', 'n1'))?.title).toBeUndefined(); // no key yet
    await sendDirectMessage(me, { privateKey: meSk, recipientPubkey: latePub, content: inside.content, subject: GRANT_SUBJECT });
    expect(await eventually(async () => (await late.get(mePub, 'notes', 'n1'))?.title)).toBe('private note');
  }, 40000);
});
