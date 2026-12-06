// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { giveAppreciation } from './give.js';

function memoryDb(seed: Record<string, Record<string, unknown>> = {}) {
  const data: Record<string, Record<string, unknown>> = JSON.parse(JSON.stringify(seed));
  return {
    data,
    get: async (holon: string, lens: string, key: string) => data[`${holon}/${lens}`]?.[String(key)] ?? null,
    getAll: async (holon: string, lens: string) => Object.values(data[`${holon}/${lens}`] ?? {}),
    put: async (holon: string, lens: string, value: { id?: unknown }) => {
      (data[`${holon}/${lens}`] ??= {})[String(value.id)] = value;
      return true;
    },
    delete: async () => true,
  };
}

describe('giveAppreciation', () => {
  it('writes the record and bumps both tallies', async () => {
    const db = memoryDb({
      'H/users': {
        anna: { id: 'anna', first_name: 'Anna', appreciationReceived: 2 },
        marco: { id: 'marco', first_name: 'Marco', appreciationGiven: 1 },
      },
    });
    const r = await giveAppreciation(db, {
      holonId: 'H',
      from: { id: 'marco', first_name: 'Marco' },
      to: { id: 'anna', first_name: 'Anna' },
      amount: 3,
      reason: 'fixed the pump',
      now: 1000,
    });
    expect(r).toMatchObject({ ok: true, received: 5, given: 4 });
    expect(db.data['H/appreciations']['1000']).toEqual({
      id: '1000',
      from: { id: 'marco', first_name: 'Marco' },
      to: { id: 'anna', first_name: 'Anna' },
      amount: 3,
      reason: 'fixed the pump',
      date: 1000,
      holonId: 'H',
    });
    expect(db.data['H/users'].anna).toMatchObject({ first_name: 'Anna', appreciationReceived: 5 });
    expect(db.data['H/users'].marco).toMatchObject({ first_name: 'Marco', appreciationGiven: 4 });
  });

  it('creates a missing sender profile and defaults amount and reason', async () => {
    const db = memoryDb({ 'H/users': { anna: { id: 'anna' } } });
    const r = await giveAppreciation(db, { holonId: 'H', from: { id: 'new', first_name: 'Nina' }, to: { id: 'anna' }, now: 5 });
    expect(r).toMatchObject({ ok: true, received: 1, given: 1, appreciation: { amount: 1, reason: 'General appreciation' } });
    expect(db.data['H/users'].new).toMatchObject({ id: 'new', appreciationGiven: 1 });
  });

  it('refuses self-appreciation and missing parties, writing nothing', async () => {
    const db = memoryDb();
    expect(await giveAppreciation(db, { holonId: 'H', from: { id: 7 }, to: { id: '7' } })).toEqual({ ok: false, reason: 'self' });
    expect(await giveAppreciation(db, { holonId: '', from: { id: 1 }, to: { id: 2 } })).toEqual({ ok: false, reason: 'invalid' });
    expect(db.data['H/appreciations']).toBeUndefined();
  });

  it('keeps the appreciation when a profile write fails', async () => {
    const db = memoryDb({ 'H/users': { anna: { id: 'anna' }, marco: { id: 'marco' } } });
    const put = db.put;
    db.put = async (holon, lens, value) => {
      if (lens === 'users') throw new Error('relay down');
      return put(holon, lens, value);
    };
    const r = await giveAppreciation(db, { holonId: 'H', from: { id: 'marco' }, to: { id: 'anna' }, now: 9 });
    expect(r).toMatchObject({ ok: true, received: null, given: null });
    expect(db.data['H/appreciations']['9']).toBeDefined();
  });
});
