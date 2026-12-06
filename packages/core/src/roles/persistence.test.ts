// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { addRole, ensureRoleChecklist, findRole, saveRole, updateRole } from './persistence.js';
import type { RolesDB } from './types.js';

function memDb(): RolesDB & { data: Record<string, Record<string, any>> } {
  const data: Record<string, Record<string, any>> = {};
  return {
    data,
    async get(h, lens, key) {
      return data[`${h}/${lens}`]?.[String(key)] ?? null;
    },
    async getAll(h, lens) {
      return Object.values(data[`${h}/${lens}`] ?? {});
    },
    async put(h, lens, value: any) {
      (data[`${h}/${lens}`] ??= {})[String(value.id)] = structuredClone(value);
      return true;
    },
    async delete(h, lens, key) {
      delete data[`${h}/${lens}`]?.[String(key)];
      return true;
    },
  };
}

describe('roles/persistence: addRole', () => {
  it('adds a fresh role', async () => {
    const db = memDb();
    const r = await addRole(db, 'h', ' Cook ', 'feeds people');
    expect(r.ok).toBe(true);
    expect(db.data['h/roles'].Cook).toMatchObject({ id: 'Cook', title: 'Cook', description: 'feeds people', participants: [] });
  });

  it('refuses to overwrite an existing role (by id or title) and keeps its members', async () => {
    const db = memDb();
    await saveRole(db, 'h', { id: 'r1', title: 'Cook', participants: [{ id: 1 }], checklistId: 'c1' });
    const byTitle = await addRole(db, 'h', 'Cook');
    expect(byTitle).toMatchObject({ ok: false, reason: 'exists' });
    const byId = await addRole(db, 'h', 'r1');
    expect(byId).toMatchObject({ ok: false, reason: 'exists' });
    expect(db.data['h/roles'].r1).toMatchObject({ participants: [{ id: 1 }], checklistId: 'c1' });
    expect(await addRole(db, 'h', '  ')).toMatchObject({ ok: false, reason: 'invalid_title' });
  });
});

describe('roles/persistence: updateRole', () => {
  it('changes the description, keeping participants, checklist link and extra fields', async () => {
    const db = memDb();
    await saveRole(db, 'h', { id: 'Cook', title: 'Cook', description: 'old', participants: [{ id: 1 }], checklistId: 'c1', created: 'x', weekSchedule: { weekKey: 'w', assignments: [] } });
    const r = await updateRole(db, 'h', 'Cook', { description: 'new' });
    expect(r.ok).toBe(true);
    expect(db.data['h/roles'].Cook).toEqual({ id: 'Cook', title: 'Cook', description: 'new', participants: [{ id: 1 }], checklistId: 'c1', created: 'x', weekSchedule: { weekKey: 'w', assignments: [] } });
  });

  it('renames in place (id kept), retitles the linked checklist, refuses a taken title', async () => {
    const db = memDb();
    await saveRole(db, 'h', { id: 'Cook', title: 'Cook', participants: [], checklistId: 'c1' });
    await saveRole(db, 'h', { id: 'Host', title: 'Host', participants: [] });
    await db.put('h', 'checklists', { id: 'c1', type: 'role', items: [], roleId: 'Cook', parentTitle: 'Cook' });
    expect(await updateRole(db, 'h', 'Cook', { title: 'Host' })).toMatchObject({ ok: false, reason: 'title_taken' });
    const r = await updateRole(db, 'h', 'Cook', { title: 'Chef' });
    expect(r.ok).toBe(true);
    expect(db.data['h/roles'].Cook.title).toBe('Chef');
    expect(db.data['h/checklists'].c1.parentTitle).toBe('Chef');
    expect((await findRole(db, 'h', 'Chef'))?.id).toBe('Cook');
    expect(await updateRole(db, 'h', 'Nobody', { description: 'x' })).toMatchObject({ ok: false, reason: 'not_found' });
  });
});

describe('roles/persistence: ensureRoleChecklist', () => {
  it('creates a role checklist and links it to the role', async () => {
    const db = memDb();
    await saveRole(db, 'h', { id: 'Cook', title: 'Cook', participants: [{ id: 1 }], checklistId: null });
    const r = await ensureRoleChecklist(db, 'h', 'Cook', { creator: 'u1' });
    expect(r.ok && r.created).toBe(true);
    expect(db.data['h/checklists']['Cook checklist']).toMatchObject({ type: 'role', roleId: 'Cook', parentTitle: 'Cook', creator: 'u1' });
    expect(db.data['h/roles'].Cook).toMatchObject({ checklistId: 'Cook checklist', participants: [{ id: 1 }] });
  });

  it('reuses the linked checklist, adopts an unlinked one, and honours a given name', async () => {
    const db = memDb();
    await saveRole(db, 'h', { id: 'Cook', title: 'Cook', participants: [] });
    await db.put('h', 'checklists', { id: 'kitchen', type: 'role', items: [], roleId: 'Cook' });
    const adopted = await ensureRoleChecklist(db, 'h', 'Cook');
    expect(adopted.ok && adopted.created).toBe(false);
    expect(adopted.ok && adopted.checklist.id).toBe('kitchen');
    expect(db.data['h/roles'].Cook.checklistId).toBe('kitchen');

    await saveRole(db, 'h', { id: 'Host', title: 'Host', participants: [] });
    const named = await ensureRoleChecklist(db, 'h', 'Host', { name: 'welcome' });
    expect(named.ok && named.checklist.id).toBe('welcome');
    expect(await ensureRoleChecklist(db, 'h', 'Nobody')).toMatchObject({ ok: false, reason: 'role_not_found' });
  });
});
