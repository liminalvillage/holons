// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import * as nip19 from 'nostr-tools/nip19';
import { createHoloSphere } from '../holosphere/factory.js';
import { getFederationSnapshot } from '../federation/snapshot.js';
import { testKey } from '../protocol/testing.js';
import { saveAllocationConfig } from './settings.js';
import { isKeyOrLink, linkSeatedHolons, seatableParty, seatingLoop } from './seating.js';

const KEY = 'a'.repeat(64);

describe('seatableParty', () => {
  it('reads holon ids, keys and Telegram ids', () => {
    expect(seatableParty('holon_abcdefghijkmnpqr')).toEqual({ id: 'holon_abcdefghijkmnpqr', kind: 'holon' });
    expect(seatableParty('greenpill-garden')).toEqual({ id: 'greenpill-garden', kind: 'holon' });
    expect(seatableParty('-1001234567890')).toEqual({ id: '-1001234567890', kind: 'holon' });
    expect(seatableParty(' 235114395 ')).toEqual({ id: '235114395', kind: 'person' });
    expect(seatableParty(KEY.toUpperCase())).toEqual({ id: KEY, kind: 'person' });
    expect(seatableParty(nip19.npubEncode(KEY))).toEqual({ id: KEY, kind: 'person' });
  });

  it('reads a Flows link to a holon or a person', () => {
    expect(seatableParty('https://flows.example/h/holon_abcdefghijkmnpqr?view=x')).toEqual({ id: 'holon_abcdefghijkmnpqr', kind: 'holon' });
    expect(seatableParty('/p/235114395')).toEqual({ id: '235114395', kind: 'person' });
    expect(seatableParty('https://flows.example/h/fund%3Aclimate')).toEqual({ id: 'fund:climate', kind: 'holon' });
  });

  it('reads a link that opens the app on a pot (?pot=), the page it names first', () => {
    expect(seatableParty('https://flows.example/?pot=holon_abcdefghijkmnpqr')).toEqual({ id: 'holon_abcdefghijkmnpqr', kind: 'holon' });
    expect(seatableParty('http://127.0.0.1:5483/?app=X&pot=holon_abcdefghijkmnpqr&ask=1')).toEqual({ id: 'holon_abcdefghijkmnpqr', kind: 'holon' });
    expect(seatableParty('https://flows.example/h/holon_garden?ask=1&pot=holon_root')).toEqual({ id: 'holon_garden', kind: 'holon' });
  });

  it('names nobody for a link to somewhere else, or a secret key', () => {
    expect(seatableParty('https://example.com/foo')).toBeNull();
    expect(seatableParty('https://example.com')).toBeNull();
    expect(seatableParty('nsec1abc')).toBeNull();
  });

  it('names nobody for empty text, words with spaces, or a broken npub', () => {
    expect(seatableParty('')).toBeNull();
    expect(seatableParty('two words')).toBeNull();
    expect(seatableParty('npub1notakey')).toBeNull();
    expect(seatableParty('x'.repeat(201))).toBeNull();
  });
});

describe('isKeyOrLink', () => {
  it('knows a key or a link from a name, whether or not it reads', () => {
    for (const text of ['npub1qqqqqqqq', 'NSEC1abc', 'https://example.com/foo', 'http://127.0.0.1:5483/?pot=holon_x', ' www.example.com/x ', KEY])
      expect(isKeyOrLink(text)).toBe(true);
    for (const text of ['Garden', 'Repair Café', 'npub club', 'Fund 2026', '', 'holon_abcdefghijkmnpqr']) expect(isKeyOrLink(text)).toBe(false);
  });
});

describe('seatingLoop', () => {
  const pots = async () => {
    const hs: any = createHoloSphere({ appName: 'seating-loop-test', privateKey: testKey().sk, store: { adapter: 'memory' } });
    await hs.ready();
    // root → fund → project → (a person)
    await saveAllocationConfig(hs, 'holon_root', { interiorPercent: 0, nzones: 1 }, { holon_fund: 1, holon_other: 1 });
    await saveAllocationConfig(hs, 'holon_fund', { interiorPercent: 0, nzones: 1 }, { holon_project: 1 });
    await saveAllocationConfig(hs, 'holon_project', { interiorPercent: 0, nzones: 1 }, {}, { [KEY]: 1 });
    return hs;
  };

  it('finds the seat that would pay the holon back, straight or through others', async () => {
    const hs = await pots();
    expect(await seatingLoop(hs, 'holon_fund', ['holon_root'])).toBe('holon_root');
    expect(await seatingLoop(hs, 'holon_project', ['holon_new', 'holon_root'])).toBe('holon_root');
    expect(await seatingLoop(hs, 'holon_project', ['holon_fund'])).toBe('holon_fund');
    expect(await seatingLoop(hs, 'holon_fund', ['holon_fund'])).toBe('holon_fund');
  });

  it('finds none in seats below, beside, or new; people cannot loop', async () => {
    const hs = await pots();
    expect(await seatingLoop(hs, 'holon_root', ['holon_fund', 'holon_project', 'holon_new'])).toBeNull();
    expect(await seatingLoop(hs, 'holon_fund', ['holon_other', KEY, '235114395'])).toBeNull();
    expect(await seatingLoop(hs, 'holon_fund', [])).toBeNull();
  });

  it('ends on a loop that is already there', async () => {
    const hs = await pots();
    await saveAllocationConfig(hs, 'holon_project', {}, { holon_fund: 1 });
    expect(await seatingLoop(hs, 'holon_other', ['holon_fund'])).toBeNull();
    expect(await seatingLoop(hs, 'holon_root', ['holon_fund'])).toBeNull();
  });
});

describe('linkSeatedHolons', () => {
  it('links the holons the record does not name yet, once, and skips people and itself', async () => {
    const hs: any = createHoloSphere({ appName: 'seating-test', privateKey: testKey().sk, store: { adapter: 'memory' } });
    await hs.ready();
    const linked = await linkSeatedHolons(hs, 'holon_fund', ['holon_alder', '235114395', KEY, 'holon_fund', 'holon_alder'], { holon_alder: 'Alder' });
    expect(linked).toEqual(['holon_alder']);
    const snap = await getFederationSnapshot(hs, 'holon_fund');
    expect(snap.federated).toEqual(['holon_alder']);
    expect(snap.partnerNames.holon_alder).toBe('Alder');
    expect(await linkSeatedHolons(hs, 'holon_fund', ['holon_alder'])).toEqual([]);
  });
});
