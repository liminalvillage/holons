// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { createHoloSphere } from '../holosphere/factory.js';
import { holonRole } from '../holosphere/authority.js';
import { holonsRegisteredBy, searchHolons } from '../holosphere/registry.js';
import { addHolonMember, holonMembers } from '../protocol/founding.js';
import { testKey } from '../protocol/testing.js';
import { loadAllocationInputs } from './cascade-load.js';
import { proposeSplit } from './split-proposals-load.js';
import { HOLON_NAME_MAX, STARTER_SPLIT, cleanHolonName, renameHolon, startHolon } from './start.js';

async function instance(sk = testKey().sk) {
  const hs: any = createHoloSphere({ appName: 'start-test', privateKey: sk, store: { adapter: 'memory' } });
  await hs.ready();
  return hs;
}

describe('startHolon', () => {
  it('founds a named holon whose first admin is the key that started it, with the starter split', async () => {
    const hs = await instance();
    const { holon, anchor } = await startHolon(hs, {
      name: '  Seed Fund ',
      description: 'Backs gardens',
      randomBytes: () => new Uint8Array(16).fill(1),
    });
    expect(holon).toBe('holon_bbbbbbbbbbbbbbbb');
    expect(anchor).toBe(hs.currentPubkey);
    expect(await holonRole(hs, holon)).toBe('admin');
    const read = await loadAllocationInputs(hs, holon);
    expect(read.configured).toBe(true);
    expect(read.name).toBe('Seed Fund');
    expect(read.description).toBe('Backs gardens');
    expect(read.config).toMatchObject({ interiorPercent: STARTER_SPLIT.interiorPercent, nzones: 3 });
  });

  it('can be found by name in the global registry right away', async () => {
    const me = testKey();
    const hs = await instance(me.sk);
    const { holon } = await startHolon(hs, { name: 'River Pot', description: 'For the valley' });
    // Found with what it says it is for, and who started it: two pots of one name are told apart.
    expect(await searchHolons(hs, 'river')).toEqual([{ id: holon, name: 'River Pot', type: 'pot', purpose: 'For the valley', by: me.pk }]);
  });

  it('needs a name', async () => {
    await expect(startHolon(await instance(), { name: '  ' })).rejects.toThrow(/name/);
  });

  it('kickstarts the whole path: seat a project and a person, then add a second admin', async () => {
    const hs = await instance();
    const other = testKey();
    const { holon } = await startHolon(hs, { name: 'Seed Fund' });
    const { proposal } = await proposeSplit(hs, holon, {
      split: { config: { ...STARTER_SPLIT }, zones: { holon_alder: 1 }, people: { [other.pk]: 2 } },
    });
    expect(proposal?.status).toBe('applied');
    const read = await loadAllocationInputs(hs, holon);
    const seats = Object.fromEntries(read.zoned.filter((p) => p.zone >= 1).map((p) => [p.id, p.zone]));
    expect(seats).toEqual({ holon_alder: 1, [other.pk]: 2 });
    await addHolonMember(hs, holon, other.pk, 'admin');
    expect((await holonMembers(hs, holon)).get(other.pk)).toBe('admin');
  });
});

describe('cleanHolonName', () => {
  it('trims, folds whitespace, and cuts a long name at a word', () => {
    expect(cleanHolonName('  Seed \n  Fund ')).toBe('Seed Fund');
    const long = cleanHolonName('word '.repeat(60));
    expect(long.length).toBeLessThanOrEqual(HOLON_NAME_MAX);
    expect(long.endsWith('word')).toBe(true);
    // One unbroken run has no word to cut at: it is cut at the limit.
    expect(cleanHolonName('x'.repeat(300))).toHaveLength(HOLON_NAME_MAX);
  });
});

describe('renameHolon', () => {
  it('an admin renames and re-describes it, on its settings and in the registry, keeping the rest', async () => {
    const me = testKey();
    const hs = await instance(me.sk);
    const { holon } = await startHolon(hs, { name: 'Sed Fund', description: 'Backs gardens' });
    await proposeSplit(hs, holon, { split: { config: { ...STARTER_SPLIT }, zones: { holon_alder: 1 }, people: {} } });
    expect(await renameHolon(hs, holon, { name: ' Seed Fund ', description: '' })).toEqual({ name: 'Seed Fund', description: '' });
    const read = await loadAllocationInputs(hs, holon);
    expect(read.name).toBe('Seed Fund');
    expect(read.description).toBeUndefined();
    expect(read.zones).toEqual({ holon_alder: 1 });
    expect(await holonRole(hs, holon)).toBe('admin');
    expect(await searchHolons(hs, 'seed')).toEqual([{ id: holon, name: 'Seed Fund', type: 'pot', by: me.pk }]);
    expect(await searchHolons(hs, 'sed fund')).toEqual([]);
    // The name alone: the description stays.
    await renameHolon(hs, holon, { description: 'For the valley' });
    await renameHolon(hs, holon, { name: 'Valley Fund' });
    expect((await loadAllocationInputs(hs, holon)).description).toBe('For the valley');
  });

  it('refuses an empty name, and anyone who is not its admin', async () => {
    const hs = await instance();
    const { holon } = await startHolon(hs, { name: 'Seed Fund' });
    await expect(renameHolon(hs, holon, { name: '  ' })).rejects.toThrow(/name/);
    const stranger = await instance(testKey().sk);
    await expect(renameHolon(stranger, holon, { name: 'Mine now' })).rejects.toThrow(/admin/);
  });
});

describe('holonsRegisteredBy', () => {
  it('lists the pots a key started, wherever that key signs in', async () => {
    const hs = await instance();
    const a = await startHolon(hs, { name: 'Alder' });
    const b = await startHolon(hs, { name: 'Birch' });
    const mine = await holonsRegisteredBy(hs, hs.currentPubkey);
    expect(mine.map((h) => h.name).sort()).toEqual(['Alder', 'Birch']);
    expect(mine.every((h) => h.type === 'pot' && !!h.created)).toBe(true);
    expect(mine.map((h) => h.id).sort()).toEqual([a.holon, b.holon].sort());
    expect(await holonsRegisteredBy(hs, testKey().pk)).toEqual([]);
    expect(await holonsRegisteredBy(hs, '')).toEqual([]);
  });
});
