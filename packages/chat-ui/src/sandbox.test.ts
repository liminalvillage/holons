// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { TurnMedia } from './media/turnMedia.js';
import { createSandboxSession } from './sandbox.js';
import { fakeToolSource, FAKE_TOOLS } from './testing.js';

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

  it('offers the chat UI tools only with a TurnMedia, and answers them locally', async () => {
    const plain = createSandboxSession({
      source: fakeToolSource(),
      holonId: HOLON,
      actor: member,
    });
    expect(plain.tools.map(t => t.name)).not.toContain('attach_picture');

    const pic = 'https://blossom.holons.io/aa.jpg';
    const source = fakeToolSource(
      [
        ...FAKE_TOOLS,
        {
          name: 'task_get',
          description: 'Get a task',
          inputSchema: {
            type: 'object',
            properties: {
              holon: { type: 'string' },
              taskId: { type: 'string' },
            },
          },
        },
      ],
      { task_get: { id: 't1', title: 'Gate', picture: pic } }
    );
    const media = new TurnMedia();
    const s = createSandboxSession({
      source,
      holonId: HOLON,
      actor: member,
      media,
      renderQr: async () => new Uint8Array([1]),
    });
    expect(s.tools.map(t => t.name)).toEqual(
      expect.arrayContaining(['attach_picture', 'send_qr_code'])
    );
    // A made-up URL is refused; a looked-up record's picture is attached.
    const bad = await s.dispatch({
      id: '1',
      name: 'attach_picture',
      input: { picture: 'https://evil.example/x.jpg' },
    });
    expect(bad.isError).toBe(true);
    await s.dispatch({ id: '2', name: 'task_get', input: { taskId: 't1' } });
    const good = await s.dispatch({
      id: '3',
      name: 'attach_picture',
      input: { picture: 't1' },
    });
    expect(good.isError).toBe(false);
    const qr = await s.dispatch({
      id: '4',
      name: 'send_qr_code',
      input: { text: 'https://dashboard.holons.io/holon_garden/' },
    });
    expect(qr.isError).toBe(false);
    expect(media.images()).toEqual([
      { kind: 'url', url: pic },
      { kind: 'bytes', bytes: new Uint8Array([1]), type: 'image/png' },
    ]);
    // UI tools never reach the tool source.
    expect(source.calls.map(c => c.name)).toEqual(['task_get']);
  });
});

describe('sandbox: writes, attribution and boards', () => {
  const S = { type: 'string' };
  const tools = [
    ...FAKE_TOOLS,
    {
      name: 'task_complete',
      description: 'Complete',
      inputSchema: {
        type: 'object',
        properties: {
          holon: S,
          taskId: S,
          completerId: S,
          isAdmin: { type: 'boolean' },
        },
      },
    },
  ];

  it('re-checks membership before a write, not before a read', async () => {
    const source = fakeToolSource(tools);
    let member = true;
    const s = createSandboxSession({
      source,
      holonId: HOLON,
      actor: member ? { ...memberActor } : memberActor,
      stillMember: async () => member,
    });
    expect(
      (
        await s.dispatch({
          id: '1',
          name: 'task_create',
          input: { title: 'x' },
        })
      ).isError
    ).toBe(false);
    member = false;
    const r = await s.dispatch({
      id: '2',
      name: 'task_create',
      input: { title: 'y' },
    });
    expect(r).toMatchObject({
      isError: true,
      content: expect.stringMatching(/no longer a member/),
    });
    expect(
      (
        await s.dispatch({
          id: '3',
          name: 'lens_get_all',
          input: { lens: 'quests' },
        })
      ).isError
    ).toBe(false);
    expect(source.calls.map(c => c.name)).toEqual([
      'task_create',
      'lens_get_all',
    ]);
  });

  it('a member completes tasks only as themself', async () => {
    const source = fakeToolSource(tools);
    const s = createSandboxSession({
      source,
      holonId: HOLON,
      actor: memberActor,
    });
    const refused = await s.dispatch({
      id: '1',
      name: 'task_complete',
      input: { taskId: 't', completerId: 'pk_other' },
    });
    expect(refused.isError).toBe(true);
    await s.dispatch({
      id: '2',
      name: 'task_complete',
      input: { taskId: 't' },
    });
    expect(source.calls[0].input).toEqual({
      taskId: 't',
      holon: HOLON,
      isAdmin: false,
      completerId: 'pk_member',
    });
  });

  it('renders boards from the scoped lens read only', async () => {
    const source = fakeToolSource(tools, {
      lens_get_all: {
        items: [
          {
            id: '1',
            title: 'Fix the gate',
            status: 'ongoing',
            participants: [],
          },
        ],
      },
    });
    const media = new TurnMedia();
    const svgs: string[] = [];
    const s = createSandboxSession({
      source,
      holonId: HOLON,
      actor: memberActor,
      media,
      boards: {
        holonName: 'Garden',
        nowLocal: () => '2026-11-29T12:00:00',
        render: async svg => {
          svgs.push(svg);
          return new Uint8Array([1]);
        },
      },
    });
    expect(s.tools.map(t => t.name)).toEqual(
      expect.arrayContaining(['send_task_board', 'send_calendar', 'send_roles'])
    );
    const r = await s.dispatch({
      id: '1',
      name: 'send_task_board',
      input: { holon: 'someone_else' },
    });
    expect(r.isError).toBe(false);
    // Both reads (the language from settings, then the quests) are pinned
    // to the bound holon, whatever the model asked for.
    expect(source.calls).toEqual([
      {
        name: 'lens_get_all',
        input: { lens: 'settings', holon: HOLON },
        actor: memberActor,
      },
      {
        name: 'lens_get_all',
        input: { lens: 'quests', holon: HOLON },
        actor: memberActor,
      },
    ]);
    expect(svgs[0]).toContain('Fix the gate');
    expect(media.images()).toHaveLength(1);
  });

  it('offers no boards without a lens reader', () => {
    const s = createSandboxSession({
      source: fakeToolSource(FAKE_TOOLS.filter(t => t.name !== 'lens_get_all')),
      holonId: HOLON,
      actor: memberActor,
      media: new TurnMedia(),
      boards: { holonName: 'G', nowLocal: () => '2026-01-01T00:00:00' },
    });
    expect(s.tools.map(t => t.name)).not.toContain('send_task_board');
  });
});

const memberActor = { id: 'pk_member', name: 'Ada', isAdmin: false };
