// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import type { LLMProvider, TurnOutput } from '@holons/ai-ui';
import type { ChatParticipant } from '@holons/core/sandbox';
import { SandboxAgent, systemPrompt, type ReplyInput } from './agent.js';
import { HolosphereChatBindings, PERSONAL_HOLONS_LENS } from './bindings.js';
import { ChatSandbox, type GroupTurn } from './chatSandbox.js';
import { GroupHistories } from './history.js';
import { MembershipSync, type MembershipOps } from './membership.js';
import type { ChatReply } from './media/reply.js';
import { receivedPicture } from './media/vision.js';
import { TurnMark, parseAck } from './reactions.js';
import { PNG_BYTES, fakeToolSource, memoryStore } from './testing.js';
import type { HeardInChat } from './toolSource.js';

/** A transport's reactions, recorded; `fail` makes the next calls throw. */
function reactions() {
  const put: Array<string | null> = [];
  let fail = false;
  return {
    put,
    failing: (on = true) => (fail = on),
    react: async (emoji: string | null) => {
      if (fail) throw new Error('reactions are off in this chat');
      put.push(emoji);
    },
  };
}

describe('parseAck', () => {
  it('a reply that is nothing but the mark is a mark', () => {
    expect(parseAck('👀')).toBe('seen');
    expect(parseAck(' 👀. ')).toBe('seen');
    expect(parseAck('✅')).toBe('done');
    expect(parseAck('✔️')).toBe('done');
    expect(parseAck('👌')).toBe('done');
  });

  it('any word makes it a reply', () => {
    expect(parseAck('✅ Added "Fix the gate".')).toBeNull();
    expect(parseAck('Noted 👀')).toBeNull();
    expect(parseAck('👀👀')).toBeNull();
    expect(parseAck('')).toBeNull();
  });
});

describe('TurnMark', () => {
  const noted: ChatReply = { text: '👀', images: [], ack: 'seen' };
  const done: ChatReply = { text: '✅', images: [], ack: 'done' };

  it('looks at once; "noted" leaves the eyes and sends nothing', async () => {
    const r = reactions();
    const mark = new TurnMark(r.react);
    mark.looking();
    expect(await mark.settle(noted)).toBeNull();
    expect(r.put).toEqual(['👀']);
  });

  it('"done" replaces the eyes, in the app\'s own emoji when it has one', async () => {
    const r = reactions();
    const mark = new TurnMark(r.react, { emoji: { done: '👌' } });
    mark.looking();
    expect(await mark.settle(done)).toBeNull();
    expect(r.put).toEqual(['👀', '👌']);
  });

  it('a reply in words goes out as it is, and the eyes go', async () => {
    const r = reactions();
    const mark = new TurnMark(r.react);
    mark.looking();
    const reply = { text: 'Three tasks are open.', images: [] };
    expect(await mark.settle(reply)).toBe(reply);
    await mark.clear();
    expect(r.put).toEqual(['👀', null]);
  });

  it('a mark with a picture sends the picture alone', async () => {
    const r = reactions();
    const mark = new TurnMark(r.react);
    mark.looking();
    const card = {
      kind: 'bytes' as const,
      bytes: PNG_BYTES,
      type: 'image/png',
    };
    expect(
      await mark.settle({ ...done, images: [card], cardOf: 't1' })
    ).toEqual({ text: '', images: [card], cardOf: 't1', ack: 'done' });
    expect(r.put).toEqual(['👀', '✅']);
  });

  it('without reactions the mark is a message of one emoji', async () => {
    const mark = new TurnMark(null);
    mark.looking();
    expect(await mark.settle(done)).toBe(done);
  });

  it('a reaction that cannot be put never loses the answer', async () => {
    const r = reactions();
    r.failing();
    const mark = new TurnMark(r.react);
    mark.looking();
    expect(await mark.settle(done)).toBe(done);
    expect(r.put).toEqual([]);
  });

  it('a failed turn takes the eyes off', async () => {
    const r = reactions();
    const mark = new TurnMark(r.react);
    mark.looking();
    await mark.clear();
    await mark.clear();
    expect(r.put).toEqual(['👀', null]);
  });
});

/** A model that answers each pass from a list: tool calls first, then the text. */
function passes(
  script: Array<{
    calls?: Array<{ name: string; input: Record<string, unknown> }>;
    answer: string;
  }>
) {
  const seen: { prompts: string[]; images: unknown[] } = {
    prompts: [],
    images: [],
  };
  let pass = 0;
  const provider: LLMProvider = {
    name: 'passes',
    begin(params) {
      const mine = script[Math.min(pass++, script.length - 1)];
      seen.prompts.push(params.userPrompt);
      seen.images.push(params.userImages);
      let turn = 0;
      return {
        async step(): Promise<TurnOutput> {
          turn++;
          if (turn === 1 && mine.calls?.length)
            return {
              text: '',
              toolCalls: mine.calls.map((c, i) => ({ id: String(i), ...c })),
              done: false,
              stopReason: 'tool_use',
            };
          return {
            text: mine.answer,
            toolCalls: [],
            done: true,
            stopReason: 'end_turn',
          };
        },
        submitToolResults() {},
        transcript: () => [],
      };
    },
  };
  return { provider, seen };
}

const actor = { id: 'pk', name: 'Ada', isAdmin: false };

function agentWith(
  script: Parameters<typeof passes>[0],
  opts: { marks?: boolean } = {}
) {
  const source = fakeToolSource();
  const model = passes(script);
  const histories = new GroupHistories();
  const agent = new SandboxAgent({
    source,
    histories,
    provider: model.provider,
    timeZone: 'UTC',
    boards: false,
    ...opts,
  });
  return { agent, source, histories, ...model };
}

describe('SandboxAgent marks', () => {
  it('the model is told to mark instead of confirming, unless marks are off', () => {
    expect(systemPrompt('Telegram')).toContain('Marks instead of words');
    expect(systemPrompt('Telegram', true, { marks: false })).not.toContain(
      'Marks instead of words'
    );
  });

  it('✅ after a write is a "done" mark, kept in the history as the emoji', async () => {
    const t = agentWith([
      {
        calls: [{ name: 'task_create', input: { title: 'Fix the gate' } }],
        answer: '✅',
      },
    ]);
    const reply = await t.agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'add a task to fix the gate',
    });
    expect(reply).toEqual({ text: '✅', images: [], ack: 'done' });
    expect(t.source.calls).toHaveLength(1);
    expect(JSON.stringify(t.histories.get('g1'))).toContain('✅');
  });

  it('👀 needs no write: the assistant only took it in', async () => {
    const t = agentWith([{ answer: '👀' }]);
    const reply = await t.agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'the plumber comes on Thursday',
    });
    expect(reply).toEqual({ text: '👀', images: [], ack: 'seen' });
    expect(t.seen.prompts).toHaveLength(1);
  });

  it('✅ with nothing written is checked like a sentence claiming it', async () => {
    const t = agentWith([
      { answer: '✅' },
      {
        calls: [{ name: 'task_create', input: { title: 'Fix the gate' } }],
        answer: '✅',
      },
    ]);
    const reply = await t.agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'the gate is broken',
    });
    expect(t.seen.prompts[1]).toContain('SYSTEM CHECK');
    expect(reply.ack).toBe('done');
    expect(t.source.calls).toHaveLength(1);
  });

  it('a ✅ that still has no write behind it is shown as seen, never as done', async () => {
    const t = agentWith([{ answer: '✅' }]);
    const reply = await t.agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'the gate is broken',
    });
    expect(reply).toEqual({ text: '👀', images: [], ack: 'seen' });
  });

  it('with marks off an emoji is just the reply', async () => {
    const t = agentWith([{ answer: '👀' }], { marks: false });
    const reply = await t.agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'the plumber comes on Thursday',
    });
    expect(reply).toEqual({ text: '👀', images: [] });
  });

  it('a photo that could not be stored is still read', async () => {
    const t = agentWith([{ answer: 'Enel, 84.20 EUR, due 12 January.' }]);
    const picture = receivedPicture(PNG_BYTES, {
      ok: false,
      reason: 'upload-failed: 503',
    });
    expect(picture).toMatchObject({
      failed: 'the picture server did not take it',
      image: { mediaType: 'image/png' },
    });
    await t.agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'how much is this bill?',
      pictures: [picture],
    });
    expect(t.seen.images[0]).toHaveLength(1);
    expect(t.seen.prompts[0]).toContain('shown above');
    expect(t.seen.prompts[0]).toContain('could not be stored');
  });
});

describe('receivedPicture', () => {
  it('hosted: the link to keep and the photo to read', () => {
    expect(
      receivedPicture(PNG_BYTES, {
        ok: true,
        url: 'https://blossom.example/a.png',
        type: 'image/png',
      })
    ).toMatchObject({
      url: 'https://blossom.example/a.png',
      image: { mediaType: 'image/png' },
    });
  });

  it('no media server here: read, and said not to be kept', () => {
    expect(receivedPicture(PNG_BYTES, null)).toMatchObject({
      failed: 'pictures cannot be stored on this bot',
      image: { mediaType: 'image/png' },
    });
  });

  it('not a picture: nothing to read', () => {
    expect(
      receivedPicture(new Uint8Array([1, 2, 3, 4]), {
        ok: false,
        reason: 'not-an-image',
      })
    ).toEqual({ failed: 'it is not a supported picture' });
  });
});

const ADA: ChatParticipant = { id: 'ada', admin: true, name: 'Ada' };
const BO: ChatParticipant = { id: 'bo', name: 'Bo' };

function sandboxWith(
  answer: (input: ReplyInput) => ChatReply | Promise<ChatReply>,
  opts: { marks?: boolean; observe?: (heard: HeardInChat) => void } = {}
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
    members: vi.fn(async () => new Map([['bot', 'admin' as const]])),
    getProfile: vi.fn(async () => ({})),
    putProfile: vi.fn(async () => undefined),
  };
  const agent = { reply: vi.fn(async (input: ReplyInput) => answer(input)) };
  let n = 0;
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
    createHolon: vi.fn(async () => `holon_${++n}`),
    ...opts,
  });
  return { sandbox, agent };
}

const turn = (over: Partial<GroupTurn> = {}): GroupTurn => ({
  chatId: 'g1',
  chatName: 'Orto',
  participants: [ADA, BO],
  participant: BO,
  isOperator: false,
  text: 'the plumber comes on Thursday',
  ...over,
});

describe('ChatSandbox marks', () => {
  it('noted: the eyes stay on the message, nothing is sent, nothing is told to a listener', async () => {
    const heard: HeardInChat[] = [];
    const r = reactions();
    const t = sandboxWith(() => ({ text: '👀', images: [], ack: 'seen' }), {
      observe: h => heard.push(h),
    });
    expect(
      await t.sandbox.handleGroupMessage(turn({ react: r.react }))
    ).toBeNull();
    expect(r.put).toEqual(['👀']);
    await new Promise(res => setTimeout(res, 0));
    // The member's words were heard; the mark is not something said.
    expect(heard.map(h => h.text)).toEqual(['the plumber comes on Thursday']);
  });

  it('done: the eyes become ✅', async () => {
    const r = reactions();
    const t = sandboxWith(() => ({ text: '✅', images: [], ack: 'done' }));
    expect(
      await t.sandbox.handleGroupMessage(
        turn({ text: 'add a task to call the plumber', react: r.react })
      )
    ).toBeNull();
    expect(r.put).toEqual(['👀', '✅']);
  });

  it('an answer in words is sent and the eyes go', async () => {
    const r = reactions();
    const t = sandboxWith(() => ({ text: 'On Thursday at 9.', images: [] }));
    expect(
      await t.sandbox.handleGroupMessage(
        turn({ text: 'when does the plumber come?', react: r.react })
      )
    ).toEqual({ text: 'On Thursday at 9.', images: [] });
    await new Promise(res => setTimeout(res, 0));
    expect(r.put).toEqual(['👀', null]);
  });

  it('an app without reactions gets the mark as a message', async () => {
    const t = sandboxWith(() => ({ text: '✅', images: [], ack: 'done' }));
    expect(await t.sandbox.handleGroupMessage(turn())).toEqual({
      text: '✅',
      images: [],
      ack: 'done',
    });
  });

  it('CHAT_REACTIONS off: the reaction is never used', async () => {
    const r = reactions();
    const t = sandboxWith(() => ({ text: 'Noted.', images: [] }), {
      marks: false,
    });
    await t.sandbox.handleGroupMessage(turn({ react: r.react }));
    expect(r.put).toEqual([]);
  });

  it('a command gets no eyes', async () => {
    const r = reactions();
    const t = sandboxWith(() => ({ text: 'x', images: [] }));
    await t.sandbox.handleGroupMessage(turn({ text: '/help', react: r.react }));
    expect(r.put).toEqual([]);
    expect(t.agent.reply).not.toHaveBeenCalled();
  });

  it('a turn that fails takes the eyes off', async () => {
    const r = reactions();
    const t = sandboxWith(() => {
      throw new Error('model down');
    });
    await expect(
      t.sandbox.handleGroupMessage(turn({ react: r.react }))
    ).rejects.toThrow('model down');
    expect(r.put).toEqual(['👀', null]);
  });

  it('a private chat is marked the same way', async () => {
    const r = reactions();
    const t = sandboxWith(() => ({ text: '✅', images: [], ack: 'done' }));
    expect(
      await t.sandbox.privateMessage({
        participant: BO,
        text: 'add milk to my list',
        react: r.react,
      })
    ).toBeNull();
    expect(r.put).toEqual(['👀', '✅']);
  });
});
