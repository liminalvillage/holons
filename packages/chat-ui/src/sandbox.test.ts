// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { fakeToolSource } from '../testing.js';
import { createSandboxSession } from './sandboxDispatch.js';

const HOLON = 'holon_garden';
const member = { id: 'pk_member', name: 'Ada', isAdmin: false };
const admin = { id: 'pk_admin', name: 'Bo', isAdmin: true };

describe('sandbox tool scoping', () => {
  it('shows the agent only holon-scoped tools, without a holon field', () => {
    const s = createSandboxSession({
      source: fakeToolSource(),
      holonId: HOLON,
      actor: member,
    });
    expect(s.tools.map(t => t.name)).toEqual(['task_create', 'lens_get_all']);
    const props = s.tools[0].inputSchema.properties as Record<string, unknown>;
    expect(Object.keys(props)).toEqual(['title']);
  });

  it('shows admin tools to group admins only', () => {
    const s = createSandboxSession({
      source: fakeToolSource(),
      holonId: HOLON,
      actor: admin,
    });
    expect(s.tools.map(t => t.name)).toContain('settings_save');
  });

  it('pins every call to the group holon', async () => {
    const source = fakeToolSource();
    const s = createSandboxSession({ source, holonId: HOLON, actor: member });
    const r = await s.dispatch({
      id: '1',
      name: 'task_create',
      input: { title: 'Water the beans' },
    });
    expect(r.isError).toBe(false);
    expect(source.calls).toEqual([
      {
        name: 'task_create',
        input: { title: 'Water the beans', holon: HOLON },
        actor: member,
      },
    ]);
    expect(s.audit).toEqual([{ name: 'task_create', ok: true }]);
  });

  it('cannot reach another holon: the call is refused and never dispatched', async () => {
    const source = fakeToolSource();
    const s = createSandboxSession({ source, holonId: HOLON, actor: admin });
    const r = await s.dispatch({
      id: '1',
      name: 'task_create',
      input: { holon: 'holon_someone_else', title: 'x' },
    });
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/only act on its own holon/);
    expect(source.calls).toHaveLength(0);
    expect(s.audit).toEqual([{ name: 'task_create', ok: false }]);
  });

  it('refuses hidden federation/global/discovery tools even if the model names them', async () => {
    const source = fakeToolSource();
    const s = createSandboxSession({ source, holonId: HOLON, actor: admin });
    for (const [name, input] of [
      ['federation_link_add', { target: 'holon_other' }],
      ['global_get', { table: 'x' }],
      ['holon_list', {}],
      ['made_up_tool', {}],
    ] as const) {
      const r = await s.dispatch({ id: name, name, input: { ...input } });
      expect(r.isError).toBe(true);
    }
    expect(source.calls).toHaveLength(0);
  });

  it('refuses admin tools for plain members', async () => {
    const source = fakeToolSource();
    const s = createSandboxSession({ source, holonId: HOLON, actor: member });
    const r = await s.dispatch({
      id: '1',
      name: 'settings_save',
      input: { settings: '{}' },
    });
    expect(r.content).toMatch(/reserved to the group's admins/);
    expect(source.calls).toHaveLength(0);
  });
});
