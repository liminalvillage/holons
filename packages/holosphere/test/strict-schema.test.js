// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Strict mode validates the caller's DATA against the lens schema — not the
 * bookkeeping the store keeps beside it (`_clock`, the resolved-pointer
 * stamp, the federation origin). A closed schema (`additionalProperties:
 * false`) on a signing instance used to accept a write and then read it back
 * as nothing, because the field clock stamped on the stored record failed
 * the same schema. And the library's own global tables (federation records,
 * schemas) are not lenses a schema is required for.
 */
import HoloSphere from '../holosphere.js';
import { generateSecretKey } from '../nostr-events.js';

const HOLON = 'strict-holon';
const schema = {
  type: 'object',
  properties: { id: { type: 'string' }, value: { type: 'number' }, unit: { type: 'string' } },
  required: ['id', 'value', 'unit'],
  additionalProperties: false,
};

describe('strict mode', () => {
  const spheres = [];
  const make = (opts = {}) => {
    const s = new HoloSphere({ appName: `strict-${spheres.length}`, strict: true, store: { adapter: 'memory' }, ...opts });
    spheres.push(s);
    return s;
  };
  afterAll(async () => { for (const s of spheres.splice(0)) { try { await s.close(); } catch { /* closed */ } } });

  test('a signed write under a closed schema reads back, and can be written again', async () => {
    const s = make({ privateKey: generateSecretKey() });
    await s.setSchema('measurements', schema);
    const item = { id: 'm1', value: 42.5, unit: 'celsius' };
    await s.put(HOLON, 'measurements', item);
    expect((await s.get(HOLON, 'measurements', 'm1'))?.value).toBe(42.5);
    expect((await s.getAll(HOLON, 'measurements')).map((m) => m.id)).toEqual(['m1']);
    // The object the caller holds (and what a read returns) carries the field
    // clock; writing it back is an ordinary edit.
    const read = await s.get(HOLON, 'measurements', 'm1');
    await expect(s.put(HOLON, 'measurements', { ...read, value: 43 })).resolves.toBeTruthy();
    await expect(s.put(HOLON, 'measurements', { ...item, value: 44 })).resolves.toBeTruthy();
    expect((await s.get(HOLON, 'measurements', 'm1')).value).toBe(44);
  });

  test('data that breaks the schema is still refused', async () => {
    const s = make({ privateKey: generateSecretKey() });
    await s.setSchema('measurements', schema);
    await expect(s.put(HOLON, 'measurements', { id: 'm2', value: 'warm', unit: 'celsius' })).rejects.toThrow(/Schema validation failed/);
    await expect(s.put(HOLON, 'measurements', { id: 'm3', value: 1, unit: 'c', extra: true })).rejects.toThrow(/Schema validation failed/);
    await expect(s.put(HOLON, 'unknown-lens', { id: 'x' })).rejects.toThrow(/Schema required/);
  });

  test('the library\'s own global tables need no schema: federation works', async () => {
    const s = make();
    await expect(s.federate('strict-a', 'strict-b')).resolves.toBe(true);
    const fed = await s.getFederation('strict-a');
    expect(fed.federated).toContain('strict-b');
  });
});
