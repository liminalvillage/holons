// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// A seat change hands the holon's sealed keys on (and takes them back): an
// invitee accepted into a sealed organization must be able to read it
// without anyone calling `privacy.sync` by hand.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import type { HoloSphere } from 'holosphere';
import { testKey } from '../protocol/testing.js';

const syncCalls: string[] = [];
vi.mock('../privacy/audience.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../privacy/audience.js')>()),
  sync: vi.fn(async (_hs: unknown, holon: string) => {
    syncCalls.push(holon);
    return {};
  }),
}));

const { createHoloSphere } = await import('../holosphere/factory.js');
const { createOrganization } = await import('./organization.js');
const { seatKey, unseatKey } = await import('./seats.js');

const owner = testKey();
const other = testKey();

let hs: HoloSphere | null = null;
beforeEach(() => {
  syncCalls.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 10, 1));
});
afterEach(async () => { await hs?.close(); hs = null; vi.useRealTimers(); });

describe('seat changes resync the holon keys', () => {
  it('syncs after seating, re-ranking and unseating, and not on a no-op', async () => {
    hs = createHoloSphere({ appName: 'seats-test', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' } });
    const org = await createOrganization(hs, { name: 'Acme' });
    syncCalls.length = 0;
    const them = other.pk;
    vi.setSystemTime(Date.now() + 5_000);
    expect(await seatKey(hs, org.id, them, 'member')).toBe(true);
    expect(syncCalls).toEqual([org.id]);
    expect(await seatKey(hs, org.id, them, 'member')).toBe(false);
    expect(syncCalls).toEqual([org.id]);
    vi.setSystemTime(Date.now() + 5_000);
    expect(await seatKey(hs, org.id, them, 'admin')).toBe(true);
    vi.setSystemTime(Date.now() + 5_000);
    expect(await unseatKey(hs, org.id, them)).toBe(true);
    expect(await unseatKey(hs, org.id, them)).toBe(false);
    expect(syncCalls).toEqual([org.id, org.id, org.id]);
  });
});

describe('the founder\'s seat', () => {
  it('is the founder\'s own: another owner is told so before anything is signed', async () => {
    hs = createHoloSphere({ appName: 'seats-test', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' } });
    const org = await createOrganization(hs, { name: 'Acme' });
    vi.setSystemTime(Date.now() + 5_000);
    await seatKey(hs, org.id, other.pk, 'owner');

    const theirs = createHoloSphere({ appName: 'seats-test', privateKey: bytesToHex(other.sk), store: { adapter: 'memory' } });
    try {
      await theirs.ready();
      const mine = hs.store as unknown as { listEventIds(h: string, l: string): string[]; getEvents(h: string, l: string, id: string): unknown[] };
      const store = theirs.store as unknown as { apply(e: unknown, o: { origin: string }): unknown };
      for (const id of mine.listEventIds(org.id, '_members')) for (const e of mine.getEvents(org.id, '_members', id)) store.apply(e, { origin: 'remote' });
      vi.setSystemTime(Date.now() + 5_000);
      await expect(unseatKey(theirs, org.id, owner.pk)).rejects.toThrow(/Only the founder/);
      await expect(seatKey(theirs, org.id, owner.pk, 'member')).rejects.toThrow(/Only the founder/);
    } finally {
      await theirs.close();
    }
  });
});
