// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import type { ChatParticipant } from '@holons/core/sandbox';
import {
  BARE_MENTION_REPLY,
  BARE_MENTION_TEXT,
  WORDLESS_REPLY_TEXT,
  type ReplyInput,
} from './agent.js';
import { HolosphereChatBindings, PERSONAL_HOLONS_LENS } from './bindings.js';
import {
  ANSWER_WINDOW_MS,
  ChatSandbox,
  isOperatorCommand,
  leavers,
  type GroupTurn,
} from './chatSandbox.js';
import { GroupHistories } from './history.js';
import { MembershipSync, type MembershipOps } from './membership.js';
import type { HeardInChat } from './toolSource.js';
import { memoryStore } from './testing.js';
import { FOLLOW_WINDOW_MS, type AddressJudge } from './addressing.js';

const ADA: ChatParticipant = { id: 'ada', admin: true, name: 'Ada' };
const BO: ChatParticipant = { id: 'bo' };

function setup(
  opts: {
    autoCreate?: boolean;
    roles?: Map<string, 'admin' | 'member'>;
    personal?: boolean;
    linkCodes?: ReturnType<typeof memoryStore>;
    keyOf?: (id: string) => string;
    observe?: (heard: HeardInChat) => void;
    judge?: AddressJudge;
    names?: string[];
  } = {}
) {
  const ops: MembershipOps = {
    botPubkey: 'bot',
    syncMembersLog: vi.fn(async () => ({
      founded: true,
      added: [],
      removed: [],
      changed: [],
    })),
    removeMember: vi.fn(async () => undefined),
    members: vi.fn(
      async () => opts.roles ?? new Map([['bot', 'admin' as const]])
    ),
    getProfile: vi.fn(async () => ({})),
    putProfile: vi.fn(async () => undefined),
  };
  const replies: ReplyInput[] = [];
  const agent = {
    reply: vi.fn(async (input: ReplyInput) => {
      replies.push(input);
      return { text: `ok ${input.holonId}`, images: [] };
    }),
  };
  const bindings = new HolosphereChatBindings(memoryStore(), 'signal');
  const personal = opts.personal
    ? new HolosphereChatBindings(
        memoryStore(),
        'signal',
        undefined,
        PERSONAL_HOLONS_LENS
      )
    : null;
  let n = 0;
  const sandbox = new ChatSandbox({
    provider: 'signal',
    surface: 'Signal',
    autoCreate: opts.autoCreate ?? true,
    bindings,
    histories: new GroupHistories(),
    membership: new MembershipSync(ops, opts.keyOf ?? (id => `key-${id}`)),
    agent,
    createHolon: vi.fn(async () => `holon_${++n}`),
    ...(personal ? { personal } : {}),
    ...(opts.linkCodes ? { linkCodes: opts.linkCodes } : {}),
    ...(opts.observe ? { observe: opts.observe } : {}),
    ...(opts.judge ? { judge: opts.judge } : {}),
    ...(opts.names ? { names: opts.names } : {}),
  });
  return { sandbox, ops, replies, agent, bindings, personal };
}

const bind = (bindings: HolosphereChatBindings) =>
  bindings.set({
    id: 'signal:g1',
    provider: 'signal',
    chatId: 'g1',
    holonId: 'holon_1',
    mode: 'linked',
    chatName: 'Orto',
    boundAt: 1,
  } as never);

const turn = (over: Partial<GroupTurn> = {}): GroupTurn => ({
  chatId: 'g1',
  chatName: 'Orto',
  participants: [ADA, BO],
  participant: BO,
  isOperator: false,
  text: 'add a task',
  ...over,
});

describe('ChatSandbox', () => {
  it('founds a holon on first contact and runs the agent as the sender', async () => {
    const t = setup();
    const reply = await t.sandbox.handleGroupMessage(
      turn({ senderName: 'Bo B' })
    );
    expect(reply).toEqual({ text: 'ok holon_1', images: [] });
    expect(t.replies[0]).toMatchObject({
      chatId: 'g1',
      holonId: 'holon_1',
      actor: { id: 'key-bo', name: 'Bo B', isAdmin: false },
    });
    expect((await t.bindings.get('g1'))?.provider).toBe('signal');
    await new Promise(r => setTimeout(r, 0));
    expect(t.ops.syncMembersLog).toHaveBeenCalledTimes(1);
  });

  it('answers commands without the agent, plain on Signal', async () => {
    const t = setup();
    const help = await t.sandbox.handleGroupMessage(turn({ text: '/help' }));
    expect(help?.text).toMatch(/\/link <holon id>/);
    expect(help?.text).not.toMatch(/\*/);
    expect(t.agent.reply).not.toHaveBeenCalled();
    const link = await t.sandbox.handleGroupMessage(
      turn({ text: '/link holon_x' })
    );
    expect(link?.text).toMatch(/Only a group admin/);
    const deny = await t.sandbox.handleGroupMessage(
      turn({ text: '/link holon_x', participant: ADA })
    );
    expect(deny?.text).toMatch(/your Signal key/);
  });

  it('links for a holon admin', async () => {
    const t = setup({
      roles: new Map([
        ['bot', 'admin'],
        ['key-ada', 'admin'],
      ]),
    });
    const out = await t.sandbox.handleGroupMessage(
      turn({ text: '/link holon_x', participant: ADA })
    );
    expect(out?.text).toMatch(/holon_x/);
    expect(await t.bindings.get('g1')).toMatchObject({
      holonId: 'holon_x',
      mode: 'linked',
      boundBy: 'key-ada',
    });
  });

  it('transcribes voice notes or asks for text', async () => {
    const t = setup();
    const ask = await t.sandbox.handleGroupMessage(
      turn({ text: '', voice: async () => null })
    );
    expect(ask?.text).toMatch(/write it as text/);
    await t.sandbox.handleGroupMessage(
      turn({ text: '', voice: async () => 'buy bread' })
    );
    expect(t.replies[0].text).toBe('buy bread');
  });

  it('a bare mention gets a short answer, not the agent', async () => {
    const t = setup();
    const out = await t.sandbox.handleGroupMessage(
      turn({ text: '', pictures: async () => [] })
    );
    expect(out?.text).toBe(BARE_MENTION_REPLY);
    expect(t.agent.reply).not.toHaveBeenCalled();
  });

  it('a bare mention after group talk reads it, guesses and asks to confirm', async () => {
    const t = setup();
    t.sandbox.overhear('g1', 'someone should fix the gate tomorrow', 'Ada');
    t.sandbox.overhear('g1', '/help');
    t.sandbox.overhear('other', 'not this group');
    await t.sandbox.handleGroupMessage(
      turn({ text: '', pictures: async () => [] })
    );
    expect(t.replies[0].text).toBe(BARE_MENTION_TEXT);
    expect(t.replies[0].recent).toEqual([
      expect.objectContaining({
        from: 'Ada',
        text: 'someone should fix the gate tomorrow',
      }),
    ]);
  });

  it('tells a listening extension what is said in a bound group, and nothing of an unbound one', async () => {
    const heard: HeardInChat[] = [];
    const t = setup({ observe: h => void heard.push(h) });
    // Not bound yet: overheard talk founds nothing and is reported to nobody.
    t.sandbox.overhear('g1', 'before the group had a holon', 'Ada');
    await new Promise(r => setTimeout(r, 0));
    expect(heard).toEqual([]);
    expect(await t.bindings.get('g1')).toBeNull();

    await t.sandbox.handleGroupMessage(turn({ text: 'add a task' }));
    t.sandbox.overhear('g1', 'we are out of olive oil', 'Ada');
    t.sandbox.overhear('g1', '/help');
    t.sandbox.overhear('other', 'another group, not bound');
    await new Promise(r => setTimeout(r, 0));
    expect(
      heard.map(h => [h.platform, h.chatId, h.holonId, h.senderName, h.text])
    ).toEqual([
      ['signal', 'g1', 'holon_1', undefined, 'add a task'],
      // What the assistant answered is part of the conversation too.
      ['signal', 'g1', 'holon_1', 'Assistant', 'ok holon_1'],
      ['signal', 'g1', 'holon_1', 'Ada', 'we are out of olive oil'],
    ]);
    // An observer that throws does not break the turn.
    const bad = setup({
      observe: () => {
        throw new Error('boom');
      },
    });
    expect(await bad.sandbox.handleGroupMessage(turn())).toEqual({
      text: 'ok holon_1',
      images: [],
    });
  });

  it('passes the recent talk along with a worded mention too', async () => {
    const t = setup();
    t.sandbox.overhear('g1', 'we are out of olive oil', 'Bo');
    await t.sandbox.handleGroupMessage(turn({ text: 'add that' }));
    expect(t.replies[0].text).toBe('add that');
    expect(t.replies[0].recent?.[0].text).toBe('we are out of olive oil');
  });

  it('after a question, the asked member answers without a mention, for a while', async () => {
    const now = { t: 0 };
    const t = setup();
    (t.sandbox as unknown as { now: () => number }).now = () => now.t;
    t.agent.reply.mockResolvedValueOnce({
      text: 'Add *olive oil* to the shopping list. Shall I?',
      images: [],
    });
    await t.sandbox.handleGroupMessage(turn({ text: 'we need olive oil' }));
    expect(t.sandbox.expectsAnswer('g1', ['bo'])).toBe(true);
    expect(t.sandbox.expectsAnswer('g1', ['ada'])).toBe(false);
    expect(t.sandbox.expectsAnswer('g2', ['bo'])).toBe(false);
    now.t = ANSWER_WINDOW_MS;
    expect(t.sandbox.expectsAnswer('g1', ['bo'])).toBe(false);
  });

  it('a bare mention ("Yes? Ask me…") waits for the plain request', async () => {
    const t = setup();
    await t.sandbox.handleGroupMessage(turn({ text: '' }));
    expect(t.sandbox.expectsAnswer('g1', ['bo'])).toBe(true);
  });

  it('a plain message naming the assistant reaches it only when the judge says it is for it', async () => {
    const judge = vi.fn(async (q: { text: string }) => /what/.test(q.text));
    const t = setup({ judge, names: ['holons'] });
    await bind(t.bindings);
    t.sandbox.overhear('g1', 'the gate is broken', 'Ada');
    expect(
      await t.sandbox.addressed('g9', ['bo'], 'holons what is left?', false)
    ).toBe(false); // unbound group: nobody is asked
    expect(
      await t.sandbox.addressed(
        'g1',
        ['bo'],
        'Holons, what is left?',
        false,
        'Bo'
      )
    ).toBe(true);
    expect(judge.mock.calls.at(-1)?.[0]).toMatchObject({
      reason: 'named',
      from: 'Bo',
      recent: [{ from: 'Ada', text: 'the gate is broken' }],
    });
    expect(
      await t.sandbox.addressed('g1', ['ada'], 'I told holons about it', false)
    ).toBe(false);
  });

  it('stays quiet on plain talk that neither names it nor follows its answer', async () => {
    const judge = vi.fn(async () => true);
    const t = setup({ judge, names: ['holons'] });
    expect(
      await t.sandbox.addressed('g1', ['bo'], 'see you tomorrow', false)
    ).toBe(false);
    expect(judge).not.toHaveBeenCalled();
  });

  it('a follow-up right after its answer is judged; long after, it is not', async () => {
    const now = { t: 0 };
    const judge = vi.fn(async () => true);
    const t = setup({ judge, names: ['holons'] });
    (t.sandbox as unknown as { now: () => number }).now = () => now.t;
    await t.sandbox.handleGroupMessage(turn({ text: 'add bread' }));
    expect(await t.sandbox.addressed('g1', ['bo'], 'and milk too', false)).toBe(
      true
    );
    expect(judge.mock.calls[0][0]).toMatchObject({
      reason: 'following',
      lastReply: { text: 'ok holon_1' },
    });
    now.t = FOLLOW_WINDOW_MS;
    expect(await t.sandbox.addressed('g1', ['bo'], 'and eggs', false)).toBe(
      false
    );
    expect(judge).toHaveBeenCalledTimes(1);
  });

  it('without premium nobody is judged (no cost, no offer)', async () => {
    const judge = vi.fn(async () => true);
    const t = setup({ judge, names: ['holons'] });
    (t.sandbox as unknown as { deps: { premium: unknown } }).deps.premium = {
      allowed: async () => false,
      offer: () => 'buy',
      describe: async () => '',
    };
    await bind(t.bindings);
    expect(await t.sandbox.addressed('g1', ['bo'], 'holons, help', false)).toBe(
      false
    );
    expect(judge).not.toHaveBeenCalled();
  });

  it('a reply that is not a question waits for nothing', async () => {
    const t = setup();
    await t.sandbox.handleGroupMessage(turn({ text: 'add bread' }));
    expect(t.sandbox.expectsAnswer('g1', ['bo'])).toBe(false);
  });

  it('a wordless mention on a reply asks the agent to guess and confirm', async () => {
    const t = setup();
    await t.sandbox.handleGroupMessage(
      turn({
        text: '',
        quoted: { text: 'the gate is broken again', from: 'Ada' },
      })
    );
    expect(t.replies[0].text).toBe(WORDLESS_REPLY_TEXT);
    expect(t.replies[0].text).toMatch(/Change nothing/);
    expect(t.replies[0].quoted).toEqual({
      text: 'the gate is broken again',
      from: 'Ada',
    });
  });

  it('passes photos', async () => {
    const t = setup();
    await t.sandbox.handleGroupMessage(
      turn({
        text: '',
        pictures: async () => [{ url: 'https://blossom.holons.io/a.jpg' }],
      })
    );
    expect(t.replies[0]).toMatchObject({
      text: '',
      pictures: [{ url: 'https://blossom.holons.io/a.jpg' }],
    });
  });

  it('passes documents, with or without words', async () => {
    const t = setup();
    const documents = async () => [
      { url: 'https://blossom.holons.io/b.pdf', name: 'quote.pdf' },
    ];
    await t.sandbox.handleGroupMessage(turn({ text: '', documents }));
    await t.sandbox.handleGroupMessage(
      turn({ text: 'remember this', documents })
    );
    expect(t.replies.map(r => [r.text, r.documents])).toEqual([
      ['', [{ url: 'https://blossom.holons.io/b.pdf', name: 'quote.pdf' }]],
      [
        'remember this',
        [{ url: 'https://blossom.holons.io/b.pdf', name: 'quote.pdf' }],
      ],
    ]);
  });

  it('without auto-create, asks for a link', async () => {
    const t = setup({ autoCreate: false });
    const out = await t.sandbox.handleGroupMessage(turn());
    expect(out?.text).toMatch(/not linked/);
  });

  it('unseats leavers and lists bindings for operators', async () => {
    const t = setup();
    await t.sandbox.handleGroupMessage(turn());
    (t.ops.members as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Map([
        ['bot', 'admin'],
        ['key-bo', 'member'],
      ])
    );
    await t.sandbox.participantsLeft('g1', [BO]);
    expect(t.ops.removeMember).toHaveBeenCalledWith('holon_1', 'key-bo');
    expect(await t.sandbox.operatorMessage('groups')).toMatch(/Orto → holon_1/);
    expect(await t.sandbox.operatorMessage('hi')).toMatch(/groups/);
  });

  it('finds leavers by id or alias', () => {
    expect(
      leavers([ADA, BO, { id: 'c', aliases: ['c2'] }], [ADA, { id: 'c2' }])
    ).toEqual([BO]);
  });
});

describe('private chats', () => {
  const SAM: ChatParticipant = { id: 'sam', name: 'Sam' };

  it('answer everything on a personal holon founded once, the sender its admin', async () => {
    const t = setup({ personal: true });
    const [a, b] = await Promise.all([
      t.sandbox.privateMessage({
        participant: SAM,
        text: 'add a task: water the figs',
      }),
      t.sandbox.privateMessage({ participant: SAM, text: 'and the olives' }),
    ]);
    expect(a?.text).toBe('ok holon_1');
    expect(b?.text).toBe('ok holon_1');
    expect(t.replies[0]).toMatchObject({
      chatId: 'dm:sam',
      holonId: 'holon_1',
      holonName: 'your personal holon',
      actor: { id: 'key-sam', name: 'Sam', isAdmin: true },
      text: 'add a task: water the figs',
    });
    expect(await t.personal!.get('dm:sam')).toMatchObject({
      holonId: 'holon_1',
      mode: 'created',
      chatName: 'Sam (personal)',
    });
    // Kept apart from the groups: reminders and the founding cap never see it.
    expect(await t.bindings.list()).toEqual([]);
    await new Promise(r => setTimeout(r, 0));
    expect(t.ops.syncMembersLog).toHaveBeenCalledWith(
      'holon_1',
      expect.anything(),
      expect.objectContaining({ prune: false })
    );
  });

  it('a linked Telegram person is the personal holon', async () => {
    const hex = 'a'.repeat(64);
    const linkCodes = memoryStore();
    await linkCodes.put('__chatlinks__', 'personBindings', {
      id: `signal:${hex}`,
      provider: 'signal',
      chatId: hex,
      holonId: '235114395',
      mode: 'linked',
      boundAt: 1,
    });
    await linkCodes.put('235114395', 'users', {
      id: '235114395',
      linkedKeys: [hex],
    });
    const t = setup({ personal: true, linkCodes, keyOf: () => hex });
    await t.sandbox.privateMessage({
      participant: SAM,
      text: 'what is on my list?',
    });
    expect(t.replies[0].holonId).toBe('235114395');
    expect(await t.personal!.get('dm:sam')).toBeNull();
  });

  it('without a personal store, plain words are not taken', async () => {
    const t = setup();
    expect(
      await t.sandbox.privateMessage({ participant: SAM, text: 'hi' })
    ).toBeNull();
    expect(t.agent.reply).not.toHaveBeenCalled();
  });

  it('operator commands are only the console verbs', () => {
    for (const c of [
      'groups',
      '/admin',
      '/groups',
      'create 2',
      'link 2 holon_x',
      'premium 1 30',
    ])
      expect(isOperatorCommand(c)).toBe(true);
    for (const c of [
      'create a task for tomorrow',
      'link the gate to the fence',
      'list my tasks',
      'hi',
      // Slash commands are tool commands now, except the console verbs.
      '/help',
      '/task Fix the gate',
    ])
      expect(isOperatorCommand(c)).toBe(false);
  });
});
