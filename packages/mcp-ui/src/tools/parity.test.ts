// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Telegram-parity tools over a fake holosphere: checklist_delete, role
// checklists, expense_update_split, role_create/role_update, user_remove,
// lunation_now, settings_patch, and the surplus sync after stock writes.
import { describe, expect, it } from 'vitest';
import { registerChecklistsTools } from './checklists.js';
import { registerExpensesTools } from './expenses.js';
import { registerInventoryTools } from './inventory.js';
import { registerLunationTools } from './lunation.js';
import { registerRolesTools } from './roles.js';
import { registerSettingsTools } from './settings.js';
import { registerUsersTools } from './users.js';
import type { ToolDeps } from './index.js';

type Result = { isError?: boolean; content: Array<{ text: string }> };
type Handler = (args: Record<string, unknown>) => Promise<Result>;

function capture() {
  const tools = new Map<string, Handler>();
  const server = {
    registerTool: (name: string, _def: unknown, handler: Handler) => tools.set(name, handler),
    tool: (name: string, ...rest: unknown[]) => tools.set(name, rest[rest.length - 1] as Handler),
  };
  return { server: server as never, tools };
}

type Db = Record<string, Record<string, any>>;

function fakeDeps(seed: Db = {}, actorId = '7') {
  const db: Db = structuredClone(seed);
  const hs = {
    appname: 'test',
    get: async (holon: string, lens: string, key?: string | number) =>
      key == null ? null : structuredClone(db[`${holon}/${lens}`]?.[String(key)] ?? null),
    getAll: async (holon: string, lens: string) => structuredClone(Object.values(db[`${holon}/${lens}`] ?? {})),
    put: async (holon: string, lens: string, rec: { id?: string | number }) => {
      (db[`${holon}/${lens}`] ??= {})[String(rec.id)] = structuredClone(rec);
      return true;
    },
    delete: async (holon: string, lens: string, key: string | number) => {
      delete db[`${holon}/${lens}`]?.[String(key)];
      return true;
    },
    propagate: async () => ({ success: 0 }),
    getFederation: async () => ({ federated: [] }),
  };
  const deps: ToolDeps = {
    getHoloSphere: async () => hs,
    resolveActor: () => ({ id: actorId, username: 'ada', first_name: 'Ada' }) as never,
  };
  return { deps, db };
}

const body = (r: Result) => JSON.parse(r.content[0].text);

describe('checklist_delete', () => {
  it('deletes a checklist, refuses agenda/shopping and a missing one', async () => {
    const { server, tools } = capture();
    const { deps, db } = fakeDeps({
      'h/checklists': {
        morning: { id: 'morning', type: 'checklist', items: [{ text: 'tea', checked: false }] },
        agenda: { id: 'agenda', type: 'agenda', items: [] },
      },
    });
    registerChecklistsTools(server, deps);
    const del = tools.get('checklist_delete')!;
    expect(body(await del({ holon: 'h', id: 'morning' }))).toMatchObject({ success: true, deleted: 'morning', items: 1 });
    expect(db['h/checklists'].morning).toBeUndefined();
    const special = await del({ holon: 'h', id: 'agenda' });
    expect(special.isError).toBe(true);
    expect(body(special).reason).toBe('special');
    expect(db['h/checklists'].agenda).toBeTruthy();
    expect(body(await del({ holon: 'h', id: 'nope' })).reason).toBe('not_found');
  });
});

describe('role checklists', () => {
  const seed: Db = { 'h/roles': { Cook: { id: 'Cook', title: 'Cook', participants: [{ id: 1 }], checklistId: null } } };

  it('checklist_create with roleId makes a role checklist and links it', async () => {
    const { server, tools } = capture();
    const { deps, db } = fakeDeps(seed);
    registerChecklistsTools(server, deps);
    const out = body(await tools.get('checklist_create')!({ holon: 'h', title: 'kitchen', roleId: 'Cook' }));
    expect(out).toMatchObject({ success: true, existing: false, checklist: { id: 'kitchen', type: 'role', roleId: 'Cook', parentTitle: 'Cook' } });
    expect(db['h/roles'].Cook).toMatchObject({ checklistId: 'kitchen', participants: [{ id: 1 }] });
    const again = body(await tools.get('checklist_create')!({ holon: 'h', title: 'other', roleId: 'Cook' }));
    expect(again).toMatchObject({ success: true, existing: true, checklist: { id: 'kitchen' } });
    expect(db['h/checklists'].other).toBeUndefined();
  });

  it('subtask_add resolves a role id to its checklist, creating and linking one', async () => {
    const { server, tools } = capture();
    const { deps, db } = fakeDeps(seed);
    registerChecklistsTools(server, deps);
    const out = body(await tools.get('subtask_add')!({ holon: 'h', checklistId: 'Cook', title: 'buy salt' }));
    expect(out.success).toBe(true);
    const id = db['h/roles'].Cook.checklistId;
    expect(id).toBe('Cook checklist');
    expect(db['h/checklists'][id]).toMatchObject({ type: 'role', roleId: 'Cook', items: [{ text: 'buy salt', checked: false }] });
    await tools.get('subtask_add')!({ holon: 'h', checklistId: 'Cook', title: 'wash pans' });
    expect(db['h/checklists'][id].items).toHaveLength(2);
  });
});

describe('expense_update_split', () => {
  const seed: Db = {
    'h/expenses': {
      e1: { id: 'e1', created: '2026-01-01T00:00:00.000Z', amount: 12, currency: 'euro', description: 'beer', paidBy: '1', splitWith: ['1'] },
    },
    'h/users': { 1: { id: '1' }, 2: { id: '2' }, 7: { id: '7' } },
  };

  it('adds the acting member by default, removes, toggles, splits among all — keeping every other field', async () => {
    const { server, tools } = capture();
    const { deps, db } = fakeDeps(seed);
    registerExpensesTools(server, deps);
    const run = tools.get('expense_update_split')!;
    expect(body(await run({ holon: 'h', id: 'e1', op: 'add' })).expense.splitWith).toEqual(['1', '7']);
    expect(body(await run({ holon: 'h', id: 'e1', op: 'remove', userId: '1' })).expense.splitWith).toEqual(['7']);
    expect(body(await run({ holon: 'h', id: 'e1', op: 'toggle', userId: '2' })).expense.splitWith).toEqual(['7', '2']);
    const all = body(await run({ holon: 'h', id: 'e1', op: 'all' })).expense;
    expect([...all.splitWith].sort()).toEqual(['1', '2', '7']);
    const { splitWith: _a, ...saved } = db['h/expenses'].e1;
    const { splitWith: _b, ...orig } = seed['h/expenses'].e1;
    expect(saved).toEqual(orig);
    expect((await run({ holon: 'h', id: 'nope', op: 'add' })).isError).toBe(true);
  });
});

describe('role_create / role_update', () => {
  it('role_create refuses an existing role instead of wiping it; role_update edits in place', async () => {
    const { server, tools } = capture();
    const { deps, db } = fakeDeps({ 'h/roles': { Cook: { id: 'Cook', title: 'Cook', description: 'old', participants: [{ id: 1 }], checklistId: 'c1' } } });
    registerRolesTools(server, deps);
    const dup = await tools.get('role_create')!({ holon: 'h', title: 'Cook', description: 'x' });
    expect(dup.isError).toBe(true);
    expect(body(dup).error).toMatch(/role_update/);
    expect(db['h/roles'].Cook).toMatchObject({ participants: [{ id: 1 }], checklistId: 'c1', description: 'old' });

    expect(body(await tools.get('role_create')!({ holon: 'h', title: 'Host' })).role).toMatchObject({ id: 'Host', participants: [] });

    const upd = body(await tools.get('role_update')!({ holon: 'h', id: 'Cook', description: 'feeds everyone' }));
    expect(upd.role).toMatchObject({ id: 'Cook', description: 'feeds everyone', participants: [{ id: 1 }], checklistId: 'c1' });
    expect((await tools.get('role_update')!({ holon: 'h', id: 'Cook', title: 'Host' })).isError).toBe(true);
    expect((await tools.get('role_update')!({ holon: 'h', id: 'Cook' })).isError).toBe(true);
  });
});

describe('user_remove', () => {
  const seed: Db = {
    'h/users': { 7: { id: '7', username: 'ada' }, 8: { id: '8', username: 'bo' }, 9: { id: '9', username: 'amb' } },
    'h/settings': { h: { id: 'h', admin: 'amb' } },
  };

  it('removes the caller by default; someone else only as admin; never the ambassador', async () => {
    const { server, tools } = capture();
    const { deps, db } = fakeDeps(seed);
    registerUsersTools(server, deps);
    const rm = tools.get('user_remove')!;
    const denied = await rm({ holon: 'h', userId: '8' });
    expect(denied.isError).toBe(true);
    expect(db['h/users']['8']).toBeTruthy();
    expect(body(await rm({ holon: 'h', userId: '8', isAdmin: true }))).toMatchObject({ success: true, removed: '8', self: false });
    expect((await rm({ holon: 'h', userId: '9', isAdmin: true })).isError).toBe(true);
    expect(body(await rm({ holon: 'h' }))).toMatchObject({ success: true, removed: '7', self: true });
    expect(db['h/users']['7']).toBeUndefined();
  });
});

describe('lunation_now', () => {
  it('answers lunation, day, phase and the next moons for a given moment', async () => {
    const { server, tools } = capture();
    const { deps } = fakeDeps({ 'h/settings': { h: { id: 'h', name: 'H', timezone: 'Europe/Rome' } } });
    registerLunationTools(server, deps);
    const out = body(await tools.get('lunation_now')!({ holon: 'h', at: '2026-11-02T12:00:00Z' }));
    expect(out).toMatchObject({ success: true, lunation: 84, timeZone: 'Europe/Rome' });
    expect(out.day).toBeGreaterThanOrEqual(23);
    expect(out.day).toBeLessThanOrEqual(24);
    expect(typeof out.phase).toBe('string');
    expect(Date.parse(out.nextNewMoon)).toBeGreaterThan(Date.parse(out.at));
    expect(Date.parse(out.nextFullMoon)).toBeGreaterThan(Date.parse(out.at));
    expect(out.suggestedActivity).toMatch(/^Day \d+:/);
    expect((await tools.get('lunation_now')!({ holon: 'h', at: 'not a date' })).isError).toBe(true);
  });
});

describe('settings_patch', () => {
  it('changes only the given keys and removes null ones', async () => {
    const { server, tools } = capture();
    const { deps, db } = fakeDeps({ 'h/settings': { h: { id: 'h', name: 'Casa', language: 'it', currencies: ['hour', 'euro'], hex: 'x' } } });
    registerSettingsTools(server, deps);
    const out = body(await tools.get('settings_patch')!({ holon: 'h', patch: JSON.stringify({ timezone: 'Europe/Rome', hex: null }) }));
    expect(out.success).toBe(true);
    expect(db['h/settings'].h).toEqual({ id: 'h', name: 'Casa', language: 'it', currencies: ['hour', 'euro'], timezone: 'Europe/Rome' });
    expect((await tools.get('settings_patch')!({ holon: 'h', patch: '[]' })).isError).toBe(true);
  });
});

describe('stock writes keep surplus offers in step, locally', () => {
  it('stock_record above the keep-back opens an auto offer on the holon only; autoOffer=false opens none', async () => {
    const { server, tools } = capture();
    const { deps, db } = fakeDeps();
    registerInventoryTools(server, deps);
    expect(body(await tools.get('stock_item_upsert')!({ holon: 'h', name: 'Flour', unit: 'kg', min: 2 })).surplus.created).toEqual([]);
    const out = body(await tools.get('stock_record')!({ holon: 'h', item: 'Flour', kind: 'add', quantity: 5 }));
    expect(out.surplus.created).toHaveLength(1);
    expect(out.surplus.created[0].supply).toMatchObject({ itemId: 'flour', quantity: 3 });
    const offer = db['h/quests']['offer-stock-flour'];
    expect(offer).toBeTruthy();
    expect(offer.published?.toPartners).toBe(false);
    expect(offer.published?.toHex).toBeUndefined();

    const off = fakeDeps({ 'h/settings': { h: { id: 'h', stock: { autoOffer: false } } } });
    const c2 = capture();
    registerInventoryTools(c2.server, off.deps);
    await c2.tools.get('stock_item_upsert')!({ holon: 'h', name: 'Flour', unit: 'kg' });
    const out2 = body(await c2.tools.get('stock_record')!({ holon: 'h', item: 'Flour', kind: 'add', quantity: 5 }));
    expect(out2.surplus.created).toEqual([]);
    expect(off.db['h/quests']?.['offer-stock-flour']).toBeUndefined();
  });
});
