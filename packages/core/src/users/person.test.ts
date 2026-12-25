// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';
import { idsOfPerson, isOneOf, peopleByKey, personDirectory } from './person.js';

const DERIVED = 'a'.repeat(64);
const OWN = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const PROVIDER = 'f'.repeat(64);
const PROVIDER_2 = 'e'.repeat(64);
const STRANGER = 'd'.repeat(64);
const HOLON = '-100200';

/** A directory record as the `shift_identity` lens holds it. */
const link = (identifier: string, pubkeys: string[], provider = PROVIDER, createdAt = 1) => ({
  id: `${provider}|${identifier}`,
  provider,
  identifier,
  pubkeys,
  createdAt,
  eventId: `${identifier}-${createdAt}`,
});
const settings = { id: HOLON, identityProviders: [PROVIDER, PROVIDER_2] };
const hostOf = (records: unknown[], trusted: unknown = settings) => ({
  getAllGlobal: vi.fn(async () => records),
  get: vi.fn(async (holon: string, lens: string) => (holon === HOLON && lens === 'settings' ? trusted : null)),
});

describe('personDirectory', () => {
  it('knows a person by their id and by every key linked to it', async () => {
    const dir = personDirectory(hostOf([link('telegram:7', [DERIVED, OWN])]));
    expect((await dir.idsOf(HOLON, OWN)).sort()).toEqual(['7', DERIVED, OWN].sort());
    expect((await dir.idsOf(HOLON, 7)).sort()).toEqual(['7', DERIVED, OWN].sort());
    // The id asked with comes first: it is the one a new entry is written under.
    expect((await dir.idsOf(HOLON, OWN))[0]).toBe(OWN);
    expect((await dir.idsOf(HOLON, OWN.toUpperCase()))[0]).toBe(OWN);
  });

  it('leaves someone nobody linked as they are', async () => {
    const dir = personDirectory(hostOf([link('telegram:7', [DERIVED])]));
    expect(await dir.idsOf(HOLON, OTHER)).toEqual([OTHER]);
    expect(await dir.idsOf(HOLON, '9')).toEqual(['9']);
  });

  it('believes only the providers the holon names: anyone can publish a link', async () => {
    const forged = link('telegram:7', [OTHER], STRANGER, 99);
    const dir = personDirectory(hostOf([link('telegram:7', [OWN]), forged, link('telegram:9', [OWN], STRANGER)]));
    // The stranger's word neither adds a key to a person nor puts a real link in doubt.
    expect(await dir.byKey(HOLON)).toEqual(new Map([[OWN, '7']]));
    // A holon that names no provider believes none.
    expect(await dir.idsOf('-999', OWN)).toEqual([OWN]);
    expect(await personDirectory(hostOf([link('telegram:7', [OWN])], null)).idsOf(HOLON, OWN)).toEqual([OWN]);
  });

  it('takes a key two people claim as neither one’s', async () => {
    const dir = personDirectory(hostOf([link('telegram:7', [DERIVED, OWN]), link('telegram:9', [OWN], PROVIDER_2)]));
    expect(await dir.idsOf(HOLON, OWN)).toEqual([OWN]);
    expect((await dir.idsOf(HOLON, 7)).sort()).toEqual(['7', DERIVED].sort());
  });

  it('is one per instance, and reads the directory once for every holon', async () => {
    const host = hostOf([link('telegram:7', [OWN])]);
    const dir = personDirectory(host);
    expect(personDirectory(host)).toBe(dir);
    await Promise.all([dir.idsOf(HOLON, 7), dir.idsOf(HOLON, OWN), dir.idsOf('-999', OWN)]);
    await dir.idsOf(HOLON, 9);
    expect(host.getAllGlobal).toHaveBeenCalledTimes(1);
    expect(host.get.mock.calls.filter(([h]) => h === HOLON)).toHaveLength(1);
  });

  it('knows people only by the id given when the directory cannot be read', async () => {
    const offline = { ...hostOf([]), getAllGlobal: async () => { throw new Error('offline'); } };
    expect(await personDirectory(offline).idsOf(HOLON, OWN)).toEqual([OWN]);
    const noSettings = { ...hostOf([link('telegram:7', [OWN])]), get: async () => { throw new Error('offline'); } };
    expect(await personDirectory(noSettings).idsOf(HOLON, OWN)).toEqual([OWN]);
    expect(await personDirectory({}).idsOf(HOLON, OWN)).toEqual([OWN]);
    // An instance that does not carry the directory's wire is not asked for it.
    const wireless = { ...hostOf([]), store: { wire: undefined } };
    await personDirectory(wireless).idsOf(HOLON, OWN);
    expect(wireless.getAllGlobal).not.toHaveBeenCalled();
  });

  it('does not keep anyone waiting on a slow relay', async () => {
    vi.useFakeTimers();
    try {
      const asked = personDirectory({ ...hostOf([]), getAllGlobal: () => new Promise(() => {}) }).idsOf(HOLON, OWN);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await asked).toEqual([OWN]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('watch', () => {
  it('hands over the people as soon as a cold directory answers, until stopped', async () => {
    vi.useFakeTimers();
    try {
      let records: unknown[] = [];
      const seen: number[] = [];
      const host = { ...hostOf([]), getAllGlobal: async () => records };
      const stop = personDirectory(host).watch(HOLON, (byKey) => seen.push(byKey.size));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(seen).toEqual([0]);
      records = [link('telegram:7', [OWN])];
      await vi.advanceTimersByTimeAsync(60_000);
      expect(seen).toEqual([0, 1]);
      stop();
      records = [link('telegram:7', [OWN, DERIVED], PROVIDER, 2)];
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(seen).toEqual([0, 1]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the plain rules', () => {
  it('collects a person’s ids from a key → person map', () => {
    expect(idsOfPerson(new Map([[OWN, '7']]), 7)).toEqual(['7', OWN]);
    expect(peopleByKey([])).toEqual(new Map());
  });

  it('matches one id or any of several, as a number or as text', () => {
    expect(isOneOf('7', 7)).toBe(true);
    expect(isOneOf(7, [OWN, '7'])).toBe(true);
    expect(isOneOf(OWN, ['7'])).toBe(false);
    expect(isOneOf(undefined, [])).toBe(false);
  });
});
