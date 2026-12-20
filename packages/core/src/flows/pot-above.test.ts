// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';
import { createHoloSphere } from '../holosphere/factory.js';
import { testKey } from '../protocol/testing.js';
import { linkSeatedHolons } from './seating.js';
import { saveAllocationConfig } from './settings.js';
import { potAbove } from './pot-above.js';

const KEY = 'a'.repeat(64);

/** A store where `tree[parent]` lists the holons its split seats, each linked as a write that seats one links it. */
async function pots(tree: Record<string, string[]>, opts: { link?: boolean } = {}) {
  const hs: any = createHoloSphere({ appName: `pot-above-${Math.random()}`, privateKey: testKey().sk, store: { adapter: 'memory' } });
  await hs.ready();
  for (const [parent, seats] of Object.entries(tree)) {
    await saveAllocationConfig(hs, parent, { interiorPercent: 0, nzones: 1 }, Object.fromEntries(seats.map((s) => [s, 1])));
    if (opts.link !== false) await linkSeatedHolons(hs, parent, seats);
  }
  return hs;
}

describe('potAbove', () => {
  it('walks up through whoever seats the holon to the top', async () => {
    const hs = await pots({ holon_root: ['holon_fund', 'holon_other'], holon_fund: ['holon_project'], holon_project: [] });
    expect(await potAbove(hs, 'holon_project')).toEqual({ pot: 'holon_root', tops: ['holon_root'], truncated: false });
    expect((await potAbove(hs, 'holon_fund')).pot).toBe('holon_root');
    expect((await potAbove(hs, 'holon_other')).pot).toBe('holon_root');
  });

  it('a holon nothing seats is its own Pot, as is one nobody wrote', async () => {
    const hs = await pots({ holon_root: ['holon_fund'] });
    expect(await potAbove(hs, 'holon_root')).toEqual({ pot: 'holon_root', tops: [], truncated: false });
    expect((await potAbove(hs, 'holon_nowhere')).pot).toBe('holon_nowhere');
    expect((await potAbove(hs, '')).pot).toBe('');
  });

  it('a partner that does not seat the holon is not above it', async () => {
    const hs = await pots({ holon_root: ['holon_fund'] });
    // Linked, never placed on a ring: a federation partner only.
    await linkSeatedHolons(hs, 'holon_friend', ['holon_fund']);
    await saveAllocationConfig(hs, 'holon_friend', { interiorPercent: 0, nzones: 1 }, { holon_fund: 0 });
    expect(await potAbove(hs, 'holon_fund')).toEqual({ pot: 'holon_root', tops: ['holon_root'], truncated: false });
  });

  it('under several tops: the nearest, then the lowest id — the same answer whoever asks', async () => {
    const hs = await pots({
      holon_zeta: ['holon_project'],
      holon_beta: ['holon_fund'],
      holon_alpha: ['holon_fund'],
      holon_fund: ['holon_project'],
    });
    // zeta seats the project itself (one step up); alpha and beta stand two up.
    expect(await potAbove(hs, 'holon_project')).toEqual({
      pot: 'holon_zeta',
      tops: ['holon_zeta', 'holon_alpha', 'holon_beta'],
      truncated: false,
    });
    expect((await potAbove(hs, 'holon_fund')).pot).toBe('holon_alpha');
  });

  it('prefers the Pot the asker is on when it is one of the tops, and only then', async () => {
    const hs = await pots({ holon_beta: ['holon_fund'], holon_alpha: ['holon_fund'], holon_fund: ['holon_project'] });
    expect((await potAbove(hs, 'holon_project', { prefer: 'holon_beta' })).pot).toBe('holon_beta');
    // A fund in the middle, the holon itself, or a stranger: not a top above.
    expect((await potAbove(hs, 'holon_project', { prefer: 'holon_fund' })).pot).toBe('holon_alpha');
    expect((await potAbove(hs, 'holon_project', { prefer: 'holon_project' })).pot).toBe('holon_alpha');
    expect((await potAbove(hs, 'holon_project', { prefer: 'holon_elsewhere' })).pot).toBe('holon_alpha');
  });

  it('a loop written by another client is walked once: with a way out it still finds the top, with none the holon stands alone', async () => {
    const out = await pots({ holon_root: ['holon_a'], holon_a: ['holon_b'], holon_b: ['holon_a', 'holon_c'], holon_c: [] });
    expect(await potAbove(out, 'holon_c')).toEqual({ pot: 'holon_root', tops: ['holon_root'], truncated: false });
    const round = await pots({ holon_a: ['holon_b'], holon_b: ['holon_a'] });
    expect(await potAbove(round, 'holon_a')).toEqual({ pot: 'holon_a', tops: [], truncated: false });
    const self = await pots({}, { link: false });
    await saveAllocationConfig(self, 'holon_me', { interiorPercent: 0, nzones: 1 }, { holon_me: 1 });
    expect((await potAbove(self, 'holon_me', { alsoAbove: () => ['holon_me'] })).pot).toBe('holon_me');
  });

  it('does not ask a fund\'s own seats who seats it: they are below', async () => {
    const projects = Array.from({ length: 40 }, (_, i) => `holon_p${String(i).padStart(2, '0')}`);
    const hs = await pots({ holon_root: ['holon_fund'], holon_fund: projects });
    const get = vi.spyOn(hs, 'get');
    expect((await potAbove(hs, 'holon_p07')).pot).toBe('holon_root');
    const read = new Set(get.mock.calls.filter((c) => c[1] === 'settings').map((c) => String(c[0])));
    // The project, the fund, the root — and no sibling.
    expect([...read].filter((id) => id.startsWith('holon_p') && id !== 'holon_p07')).toEqual([]);
    expect(read.has('holon_fund') && read.has('holon_root')).toBe(true);
  });

  it('takes hints for who might be above, and still asks their split', async () => {
    // Seated, but the seat's own record was never given the link back.
    const hs = await pots({ holon_root: ['holon_fund'], holon_fund: ['holon_project'] }, { link: false });
    expect((await potAbove(hs, 'holon_project')).pot).toBe('holon_project');
    const alsoAbove = vi.fn((id: string) => (id === 'holon_project' ? ['holon_fund', 'holon_liar', KEY, '235114395'] : id === 'holon_fund' ? ['holon_root'] : []));
    expect(await potAbove(hs, 'holon_project', { alsoAbove })).toEqual({ pot: 'holon_root', tops: ['holon_root'], truncated: false });
  });

  it('stops at its bound and says so: the highest holon reached stands for the top', async () => {
    const hs = await pots({ holon_4: ['holon_3'], holon_3: ['holon_2'], holon_2: ['holon_1'], holon_1: ['holon_0'] });
    expect(await potAbove(hs, 'holon_0', { maxHolons: 2 })).toEqual({ pot: 'holon_2', tops: ['holon_2'], truncated: true });
    expect(await potAbove(hs, 'holon_0')).toEqual({ pot: 'holon_4', tops: ['holon_4'], truncated: false });
  });

  it('is quiet about a store that cannot be read', async () => {
    const hs = { get: async () => Promise.reject(new Error('offline')), getFederation: async () => Promise.reject(new Error('offline')) };
    expect(await potAbove(hs, 'holon_x')).toEqual({ pot: 'holon_x', tops: [], truncated: false });
  });
});
