// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { registerAppreciationTools } from './appreciation.js';
import type { ToolDeps } from './index.js';

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;

function setup() {
  const db: Record<string, Record<string, any>> = {
    'h/users': {
      anna: { id: 'anna', first_name: 'Anna', username: 'anna_b' },
      marco: { id: 'marco', first_name: 'Marco', appreciationReceived: 2 },
      mara: { id: 'mara', first_name: 'Mara' },
    },
  };
  const hs = {
    get: async (holon: string, lens: string, key: string) => db[`${holon}/${lens}`]?.[key] ?? null,
    getAll: async (holon: string, lens: string) => Object.values(db[`${holon}/${lens}`] ?? {}),
    put: async (holon: string, lens: string, rec: { id?: string }) => {
      (db[`${holon}/${lens}`] ??= {})[String(rec.id)] = rec;
      return true;
    },
    delete: async () => true,
  };
  const deps: ToolDeps = { getHoloSphere: async () => hs, resolveActor: () => ({ id: 'anna', first_name: 'Anna' }) };
  const tools = new Map<string, Handler>();
  registerAppreciationTools({ registerTool: (n: string, _d: unknown, h: Handler) => tools.set(n, h) } as never, deps);
  const call = async (args: Record<string, unknown>) => {
    const r = await tools.get('appreciation_create')!(args);
    return { error: r.isError === true, body: JSON.parse(r.content[0].text) };
  };
  return { db, call };
}

describe('appreciation_create', () => {
  it('appreciates a member by name from the caller, bumping both tallies', async () => {
    const { db, call } = setup();
    const r = await call({ holon: 'h', to: 'Marco', amount: 2, reason: 'the pump' });
    expect(r.body).toMatchObject({ success: true, received: 4, given: 2, appreciation: { amount: 2, reason: 'the pump' } });
    expect(r.body.appreciation.from).toEqual({ id: 'anna', first_name: 'Anna' });
    expect(r.body.appreciation.to).toEqual({ id: 'marco', first_name: 'Marco' });
    expect(Object.values(db['h/appreciations'])).toHaveLength(1);
    expect(db['h/users'].anna.appreciationGiven).toBe(2);
  });

  it('accepts an exact id', async () => {
    const { call } = setup();
    expect((await call({ holon: 'h', to: 'mara' })).body.appreciation.to.id).toBe('mara');
  });

  it('refuses self, unknown members, and ambiguous names', async () => {
    const { db, call } = setup();
    expect((await call({ holon: 'h', to: '@anna_b' })).body.error).toMatch(/yourself/);
    expect((await call({ holon: 'h', to: 'Giulia' })).error).toBe(true);
    expect(db['h/appreciations']).toBeUndefined();
  });
});
