// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * An enforced read shows, for a pointer a counted key signed, what THAT
 * pointer resolves to. The plain read's value at the same id is only a
 * shortcut, and only when it is the resolution of that very claim: whoever
 * wrote last wins the plain record, so a stranger's newer plain event at the
 * pointer's address must not be shown as the holon's own item — however it
 * dresses itself (a forged `_hologram` stamp included).
 */
import HoloSphere from '../holosphere.js';
import { buildEvent, generateSecretKey, getPublicKey } from '../nostr-events.js';

const APP = 'pointer-value-test';
const MINE = '-100910';     // governed: only the member counts
const SOURCE = '-100911';   // open
const soul = (id) => `${APP}/${SOURCE}/quests/${id}`;

describe('signing: the value of an authorized pointer', () => {
  const spheres = [];
  afterAll(async () => { for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* closed */ } } });

  const memberSk = generateSecretKey(), memberPub = getPublicKey(memberSk);
  const strangerSk = generateSecretKey();
  const authority = async (_holo, holon) => (holon === MINE ? (pub) => pub === memberPub : null);
  let clock = Math.floor(Date.now() / 1000) + 10;
  const plant = (holo, holon, item, sk) => {
    const evt = buildEvent({ holon, lens: 'quests', item, sk, created_at: ++clock, extraTags: [['n', APP]] });
    expect(holo.store.apply(evt, { origin: 'remote' }).applied).toBe(true);
  };
  const make = async () => {
    const s = new HoloSphere({ appName: APP, privateKey: memberSk, store: { adapter: 'memory' }, signing: { enforce: 'authority', authority } });
    spheres.push(s);
    await s.ready();
    plant(s, SOURCE, { id: 'q1', title: 'the real quest' }, memberSk);
    plant(s, MINE, { id: 'q1', soul: soul('q1') }, memberSk);      // the member's pointer
    return s;
  };

  test('the pointer resolves to its source', async () => {
    const holo = await make();
    const view = await holo.getAll(MINE, 'quests');
    expect(view.map((q) => q.title)).toEqual(['the real quest']);
    expect((await holo.get(MINE, 'quests', 'q1')).title).toBe('the real quest');
  });

  test('a stranger\'s newer plain record at the pointer\'s address is not its value', async () => {
    const holo = await make();
    plant(holo, MINE, { id: 'q1', title: 'forged' }, strangerSk);
    const view = await holo.getAll(MINE, 'quests');
    expect(view.map((q) => q.title)).toEqual(['the real quest']);
    expect((await holo.get(MINE, 'quests', 'q1')).title).toBe('the real quest');
  });

  test('nor is one that forges the resolved-pointer stamp', async () => {
    const holo = await make();
    plant(holo, MINE, { id: 'q1', title: 'forged', _hologram: { soul: soul('q1'), sourceHolon: SOURCE } }, strangerSk);
    const view = await holo.getAll(MINE, 'quests');
    expect(view.map((q) => q.title)).toEqual(['the real quest']);
  });
});
