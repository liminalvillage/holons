// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import type { LLMProvider } from '@holons/ai-ui';
import { PERSONAL_HOLONS_LENS } from '@holons/core/holons';
import type { ChatParticipant } from '@holons/core/sandbox';
import { SandboxAgent } from './agent.js';
import { HolosphereChatBindings } from './bindings.js';
import {
  ChatSandbox,
  isOperatorCommand,
  type GroupTurn,
} from './chatSandbox.js';
import { formatCommandResult } from './command.js';
import { GroupHistories } from './history.js';
import { MembershipSync, type MembershipOps } from './membership.js';
import { FAKE_TOOLS, fakeToolSource, memoryStore } from './testing.js';

/** A model that must never be asked: typed commands skip it. */
const noModel: LLMProvider = {
  name: 'none',
  begin() {
    throw new Error('the model was asked');
  },
};

const S = { type: 'string' };
const TOOLS = [
  ...FAKE_TOOLS,
  {
    name: 'task_complete',
    description: 'Complete a task',
    inputSchema: {
      type: 'object',
      properties: { holon: S, taskId: S },
      required: ['holon', 'taskId'],
    },
  },
];

function agentWith(results: Record<string, unknown> = {}) {
  const source = fakeToolSource(TOOLS, results);
  const histories = new GroupHistories();
  const agent = new SandboxAgent({
    source,
    histories,
    provider: noModel,
    timeZone: 'Europe/Rome',
    boards: false,
  });
  return { source, agent, histories };
}

const member = { id: 'pk-bo', name: 'Bo', isAdmin: false };

describe('SandboxAgent.command', () => {
  it('offers the board commands only when the holon can be read', () => {
    const knows = (tools: typeof TOOLS) =>
      new SandboxAgent({
        source: fakeToolSource(tools),
        histories: new GroupHistories(),
        provider: noModel,
      }).knowsCommand('tasks');
    const others = TOOLS.filter(t => t.name !== 'lens_get_all');
    const reader = {
      name: 'lens_get_all',
      description: 'Read a lens',
      inputSchema: {
        type: 'object',
        properties: { holon: S, lens: S },
        required: ['holon', 'lens'],
      },
    };
    expect(knows(others)).toBe(false);
    expect(knows([...others, reader])).toBe(true);
  });

  it('runs the tool at once, pinned to the holon, without the model', async () => {
    const { source, agent, histories } = agentWith({
      task_create: { success: true, task: { id: 't1', title: 'Fix the gate' } },
    });
    const reply = await agent.command({
      chatId: 'g1',
      holonId: 'holon_g1',
      actor: member,
      text: '/task Fix the gate',
    });
    expect(reply).toEqual({ text: 'Done: Fix the gate (t1)', images: [] });
    expect(source.calls).toEqual([
      {
        name: 'task_create',
        input: { holon: 'holon_g1', title: 'Fix the gate' },
        actor: member,
      },
    ]);
    // The assistant sees it in the group's history afterwards.
    expect(histories.get('g1').map(m => m.content)).toEqual([
      '/task Fix the gate',
      'Done: Fix the gate (t1)',
    ]);
  });

  it('cannot reach another holon by naming it', async () => {
    const { source, agent } = agentWith();
    // holon is hidden from the sandboxed schema: "holon=…" is free text.
    await agent.command({
      chatId: 'g1',
      holonId: 'holon_g1',
      actor: member,
      text: '/task holon=holon_evil',
    });
    expect(source.calls[0].input).toEqual({
      holon: 'holon_g1',
      title: 'holon=holon_evil',
    });
    // With the title given, there is nowhere for it to go: refused.
    const r = await agent.command({
      chatId: 'g1',
      holonId: 'holon_g1',
      actor: member,
      text: '/task_create title=x holon=holon_evil',
    });
    expect(r?.text).toMatch(/takes no free text/);
    expect(source.calls).toHaveLength(1);
  });

  it('answers usage, admin-only and unknown commands without a call', async () => {
    const { source, agent } = agentWith();
    const base = { chatId: 'g1', holonId: 'h', actor: member };
    expect((await agent.command({ ...base, text: '/done' }))?.text).toMatch(
      /Missing taskId\.\nUsage: \/done <taskId>/
    );
    expect(
      (await agent.command({ ...base, text: '/settings_save x' }))?.text
    ).toBe('Only group admins can use /settings_save.');
    expect(await agent.command({ ...base, text: '/frobnicate' })).toBeNull();
    // Denied for everyone: not a command at all.
    expect(await agent.command({ ...base, text: '/global_get x' })).toBeNull();
    expect(await agent.command({ ...base, text: 'add a task' })).toBeNull();
    expect(source.calls).toHaveLength(0);
  });

  it('a photo sent with a command fills the picture field', async () => {
    const source = fakeToolSource([
      {
        name: 'task_create',
        inputSchema: {
          type: 'object',
          properties: { holon: S, title: S, picture: S },
          required: ['holon', 'title'],
        },
      },
    ]);
    const agent = new SandboxAgent({
      source,
      histories: new GroupHistories(),
      provider: noModel,
      timeZone: 'UTC',
      boards: false,
    });
    await agent.command({
      chatId: 'g1',
      holonId: 'h',
      actor: member,
      text: '/task Gate',
      pictures: [{ url: 'https://media.example/p.jpg' }],
    });
    expect(source.calls[0].input).toMatchObject({
      picture: 'https://media.example/p.jpg',
    });
  });

  it('knows its commands and lists them', () => {
    const { agent } = agentWith();
    expect(agent.knowsCommand('task')).toBe(true);
    expect(agent.knowsCommand('task_create')).toBe(true);
    expect(agent.knowsCommand('settings_save')).toBe(true);
    expect(agent.knowsCommand('global_get')).toBe(false);
    expect(agent.commandHelp(false)).toMatch(/\/task <title>\n\/done <taskId>/);
  });
});

describe('ChatSandbox with typed commands', () => {
  const BO: ChatParticipant = { id: 'bo', name: 'Bo' };
  function setup() {
    const ops: MembershipOps = {
      botPubkey: 'bot',
      syncMembersLog: vi.fn(async () => ({
        founded: true,
        added: [],
        removed: [],
        changed: [],
      })),
      removeMember: vi.fn(async () => undefined),
      members: vi.fn(async () => new Map([['bot', 'admin' as const]])),
      getProfile: vi.fn(async () => ({})),
      putProfile: vi.fn(async () => undefined),
    };
    const { source, agent } = agentWith();
    const premium = {
      allowed: vi.fn(async () => false),
      offer: () => 'Subscribe for AI.',
      describe: async () => 'no premium',
    };
    const sandbox = new ChatSandbox({
      provider: 'signal',
      surface: 'Signal',
      autoCreate: true,
      bindings: new HolosphereChatBindings(memoryStore(), 'signal'),
      personal: new HolosphereChatBindings(
        memoryStore(),
        'signal',
        undefined,
        PERSONAL_HOLONS_LENS
      ),
      histories: new GroupHistories(),
      membership: new MembershipSync(ops, id => `key-${id}`),
      agent,
      premium,
      createHolon: vi.fn(async () => 'holon_1'),
    });
    return { sandbox, source, premium };
  }
  const turn = (text: string): GroupTurn => ({
    chatId: 'g1',
    chatName: 'Orto',
    participants: [BO],
    participant: BO,
    isOperator: false,
    text,
  });

  it('runs a group command on the group holon, free of AI premium', async () => {
    const t = setup();
    const reply = await t.sandbox.handleGroupMessage(turn('/task Water'));
    expect(t.source.calls[0]).toMatchObject({
      name: 'task_create',
      input: { holon: 'holon_1', title: 'Water' },
      actor: { id: 'key-bo', isAdmin: false },
    });
    expect(reply?.text).toBe('holon: holon_1');
    expect(t.premium.allowed).not.toHaveBeenCalled();
  });

  it('answers an unknown command instead of guessing', async () => {
    const t = setup();
    expect(
      (await t.sandbox.handleGroupMessage(turn('/frobnicate it')))?.text
    ).toBe('I do not know /frobnicate. Send /help for the commands.');
    expect(t.source.calls).toHaveLength(0);
  });

  it('/help lists the tool commands too', async () => {
    const t = setup();
    const text = (await t.sandbox.handleGroupMessage(turn('/help')))?.text;
    expect(text).toMatch(/\/holon/);
    expect(text).toMatch(/\/task <title>/);
  });

  it('runs a private command on the personal holon', async () => {
    const t = setup();
    await t.sandbox.privateMessage({ participant: BO, text: '/task Call Ada' });
    expect(t.source.calls[0]).toMatchObject({
      name: 'task_create',
      input: { holon: 'holon_1', title: 'Call Ada' },
      actor: { isAdmin: true },
    });
    expect(
      (await t.sandbox.privateMessage({ participant: BO, text: '/help' }))?.text
    ).toMatch(/\/task <title>/);
  });

  it('counts commands as addressed to the bot', () => {
    const t = setup();
    expect(t.sandbox.isCommand('/task x')).toBe(true);
    expect(t.sandbox.isCommand('/linkcode')).toBe(true);
    expect(t.sandbox.isCommand('/frobnicate')).toBe(false);
    expect(t.sandbox.isCommand('task x')).toBe(false);
  });
});

describe('isOperatorCommand', () => {
  it('takes only the operator verbs, so operators can type tool commands', () => {
    expect(isOperatorCommand('/groups')).toBe(true);
    expect(isOperatorCommand('/admin')).toBe(true);
    expect(isOperatorCommand('groups')).toBe(true);
    expect(isOperatorCommand('link 2 holon_x')).toBe(true);
    expect(isOperatorCommand('/task Fix the gate')).toBe(false);
  });
});

describe('formatCommandResult', () => {
  it('says why a call failed', () => {
    expect(
      formatCommandResult('done', 'refused: the task is locked', true)
    ).toBe('/done did not work: the task is locked');
    expect(
      formatCommandResult(
        'done',
        JSON.stringify({ success: false, error: 'no such task' }),
        false
      )
    ).toBe('/done did not work: no such task');
  });

  it('lists what a tool returned', () => {
    const items = Array.from({ length: 22 }, (_, i) => ({
      id: `r${i}`,
      title: `Role ${i}`,
    }));
    const text = formatCommandResult(
      'roles',
      JSON.stringify({ roles: items }),
      false
    );
    expect(text.split('\n')[0]).toBe('roles (22):');
    expect(text).toMatch(/• Role 0 \(r0\)/);
    expect(text).toMatch(/… and 2 more$/);
  });

  it('keeps a board summary when the image says the rest', () => {
    expect(
      formatCommandResult(
        'tasks',
        'Image attached to your reply (3 open task(s)). Do not repeat the list.',
        false,
        true
      )
    ).toBe('3 open task(s)');
  });
});
