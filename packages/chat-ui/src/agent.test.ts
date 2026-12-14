// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import type {
  HistoryMessage,
  LLMProvider,
  ToolResult,
  TurnOutput,
} from '@holons/ai-ui';
import { SandboxAgent, contextLines } from './agent.js';
import { GroupHistories } from './history.js';
import { FAKE_TOOLS, PNG_BYTES, fakeToolSource } from './testing.js';
import {
  MAX_VISION_BYTES,
  MAX_VISION_IMAGES,
  promptImage,
  viewable,
} from './media/vision.js';

/** A scripted model: turn 1 calls the given tools, turn 2 answers. */
function scripted(
  calls: Array<{ name: string; input: Record<string, unknown> }>,
  answer: string
) {
  const seen: {
    history?: HistoryMessage[];
    results: ToolResult[];
    tools: string[];
  } = { results: [], tools: [] };
  const provider: LLMProvider = {
    name: 'scripted',
    begin(params) {
      seen.history = params.history;
      seen.tools = params.tools.map(t => t.name);
      let turn = 0;
      return {
        async step(): Promise<TurnOutput> {
          turn++;
          if (turn === 1 && calls.length) {
            return {
              text: '',
              toolCalls: calls.map((c, i) => ({ id: String(i), ...c })),
              done: false,
              stopReason: 'tool_use',
            };
          }
          return {
            text: answer,
            toolCalls: [],
            done: true,
            stopReason: 'end_turn',
          };
        },
        submitToolResults(results) {
          seen.results.push(...results);
        },
        transcript: () => [],
      };
    },
  };
  return { provider, seen };
}

const actor = { id: 'pk', name: 'Ada', isAdmin: false };

describe('SandboxAgent', () => {
  it('a model asking for another holon is refused; the tool never runs', async () => {
    const source = fakeToolSource();
    const { provider, seen } = scripted(
      [{ name: 'task_create', input: { holon: 'holon_evil', title: 'x' } }],
      'I could not do that here.'
    );
    const agent = new SandboxAgent({
      source,
      histories: new GroupHistories(),
      provider,
      timeZone: 'Europe/Rome',
    });
    const reply = await agent.reply({
      chatId: 'g1',
      holonId: 'holon_g1',
      actor,
      text: 'what can you do',
    });
    expect(reply).toEqual({ text: 'I could not do that here.', images: [] });
    expect(source.calls).toHaveLength(0);
    expect(seen.results[0].isError).toBe(true);
    expect(seen.tools).not.toContain('global_get');
  });

  it('runs scoped calls against the group holon', async () => {
    const source = fakeToolSource();
    const { provider } = scripted(
      [{ name: 'task_create', input: { title: 'Fix the gate' } }],
      'Added "Fix the gate".'
    );
    const agent = new SandboxAgent({
      source,
      histories: new GroupHistories(),
      provider,
      timeZone: 'Europe/Rome',
    });
    await agent.reply({
      chatId: 'g1',
      holonId: 'holon_g1',
      actor,
      text: 'add a task to fix the gate',
    });
    expect(source.calls[0].input).toEqual({
      title: 'Fix the gate',
      holon: 'holon_g1',
    });
    expect(source.calls[0].actor).toEqual(actor);
  });

  it('keeps history per group, never shared', async () => {
    const histories = new GroupHistories();
    const one = scripted([], 'reply one');
    const agentOne = new SandboxAgent({
      source: fakeToolSource(),
      histories,
      provider: one.provider,
      timeZone: 'UTC',
    });
    await agentOne.reply({
      chatId: 'g1',
      holonId: 'holon_g1',
      actor,
      text: 'secret plans of group one',
    });
    const two = scripted([], 'reply two');
    const agentTwo = new SandboxAgent({
      source: fakeToolSource(),
      histories,
      provider: two.provider,
      timeZone: 'UTC',
    });
    await agentTwo.reply({
      chatId: 'g2',
      holonId: 'holon_g2',
      actor,
      text: 'hello',
    });
    expect(two.seen.history).toEqual([]);
    expect(histories.get('g1').map(m => m.content)).toEqual([
      'secret plans of group one',
      'reply one',
    ]);
  });

  const S = { type: 'string' };
  const READ_TOOLS = [
    ...FAKE_TOOLS,
    {
      name: 'task_get',
      description: 'Get a task',
      inputSchema: { type: 'object', properties: { holon: S, taskId: S } },
    },
    {
      name: 'task_list',
      description: 'List tasks',
      inputSchema: { type: 'object', properties: { holon: S } },
    },
  ];
  const PIC = 'https://blossom.holons.io/abc.jpg';

  const CARD = new Uint8Array([9, 9, 9]);
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
  ]);
  /** A turn that fetched one task, with the card screenshot stubbed. */
  async function cardTurn(
    task: Record<string, unknown>,
    extra: Partial<ConstructorParameters<typeof SandboxAgent>[0]> = {}
  ) {
    const pages: string[] = [];
    const agent = new SandboxAgent({
      source: fakeToolSource(READ_TOOLS, { task_get: { success: true, task } }),
      histories: new GroupHistories(),
      provider: scripted(
        [{ name: 'task_get', input: { taskId: String(task.id) } }],
        'Here it is.'
      ).provider,
      timeZone: 'UTC',
      renderCard: async page => {
        pages.push(page);
        return CARD;
      },
      ...extra,
    });
    const reply = await agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'show me the task',
    });
    return { reply, pages };
  }
  const card = { kind: 'bytes', bytes: CARD, type: 'image/png' };

  it('sends the Telegram quest card of the one task a turn is about', async () => {
    const { reply, pages } = await cardTurn({
      id: 't1',
      title: 'Fix the <gate>',
      status: 'ongoing',
      participants: [{ id: 'a', first_name: 'Ada' }],
    });
    expect(reply.images).toEqual([card]);
    expect(pages[0]).toContain('quest-card-container');
    expect(pages[0]).toContain('Fix the &lt;gate&gt;');
    expect(pages[0]).toContain('Ada');
  });

  it('embeds the picture in the card (fetched behind the media guard)', async () => {
    const { reply, pages } = await cardTurn(
      { id: 't1', title: 'Gate', picture: PIC },
      {
        media: {
          fetch: (async () =>
            new Response(PNG, { status: 200 })) as unknown as typeof fetch,
        },
      }
    );
    expect(reply.images).toEqual([card]);
    expect(pages[0]).toContain('class="qc-media"');
    expect(pages[0]).toContain('data:image/png;base64,');
  });

  it('a picture the guard refuses stays out of the card and goes after it', async () => {
    const { reply, pages } = await cardTurn(
      { id: 't1', title: 'Gate', picture: 'https://evil.example/x.jpg' },
      {}
    );
    expect(pages[0]).not.toContain('evil.example');
    expect(reply.images).toEqual([
      card,
      { kind: 'url', url: 'https://evil.example/x.jpg' },
    ]);
  });

  it('no card for offers, with boards off, or when rendering fails', async () => {
    expect(
      (await cardTurn({ id: 'o', title: 'Bike', type: 'offer' })).reply.images
    ).toEqual([]);
    expect(
      (await cardTurn({ id: 't', title: 'Gate' }, { boards: false })).reply
        .images
    ).toEqual([]);
    expect(
      (
        await cardTurn(
          { id: 't', title: 'Gate' },
          {
            renderCard: async () => {
              throw new Error('no chromium');
            },
          }
        )
      ).reply.images
    ).toEqual([]);
  });

  it('a task made from a voice note keeps the transcript and the recording link', async () => {
    const VOICE = 'https://blossom.holons.io/v.ogg';
    const tools = [
      ...READ_TOOLS,
      {
        name: 'task_update',
        description: 'Update a task',
        inputSchema: {
          type: 'object',
          properties: { holon: S, taskId: S, description: S },
        },
      },
    ];
    const source = fakeToolSource(tools, {
      task_create: {
        success: true,
        task: { id: 't7', title: 'Fix the gate', description: 'Hinge loose' },
      },
    });
    const agent = new SandboxAgent({
      source,
      histories: new GroupHistories(),
      provider: scripted(
        [{ name: 'task_create', input: { title: 'Fix the gate' } }],
        'Added.'
      ).provider,
      timeZone: 'UTC',
      renderCard: async () => CARD,
    });
    await agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'fix the gate saturday',
      audio: [
        { transcript: 'fix the gate saturday', url: VOICE, quoted: false },
      ],
    });
    const update = source.calls.find(c => c.name === 'task_update');
    expect(update?.input).toMatchObject({
      holon: 'h1',
      taskId: 't7',
      description: `Hinge loose\n\nfix the gate saturday\n🎙 Voice note: ${VOICE}`,
    });
  });

  it('no card when the turn only listed tasks', async () => {
    const source = fakeToolSource(READ_TOOLS, {
      task_list: {
        tasks: [
          { id: 't1', title: 'Gate' },
          { id: 't2', title: 'Beans' },
        ],
      },
    });
    const agent = new SandboxAgent({
      source,
      histories: new GroupHistories(),
      provider: scripted([{ name: 'task_list', input: {} }], 'Two.').provider,
      timeZone: 'UTC',
      renderCard: async () => CARD,
    });
    const reply = await agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'tasks',
    });
    expect(reply.images).toEqual([]);
  });

  it('does not pick a picture out of a list', async () => {
    const source = fakeToolSource(READ_TOOLS, {
      task_list: {
        tasks: [
          { id: 't1', title: 'Gate', picture: PIC },
          { id: 't2', title: 'Beans' },
        ],
      },
    });
    const { provider } = scripted(
      [{ name: 'task_list', input: {} }],
      'Two tasks.'
    );
    const agent = new SandboxAgent({
      source,
      histories: new GroupHistories(),
      provider,
      timeZone: 'UTC',
    });
    const reply = await agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'what tasks are there',
    });
    expect(reply.images).toEqual([]);
  });

  it('hands an inbound photo to the model and lets it be stored on a task', async () => {
    const source = fakeToolSource(READ_TOOLS);
    const seenPrompts: string[] = [];
    const inner = scripted(
      [{ name: 'task_update', input: { taskRef: 'gate', picture: PIC } }],
      'Added the picture to the gate task.'
    );
    const provider = {
      ...inner.provider,
      begin(params: Parameters<typeof inner.provider.begin>[0]) {
        seenPrompts.push(params.userPrompt);
        return inner.provider.begin(params);
      },
    };
    // task_update is not in READ_TOOLS: the call is refused, which is fine —
    // this test is about what the model is told.
    const agent = new SandboxAgent({
      source,
      histories: new GroupHistories(),
      provider,
      timeZone: 'UTC',
    });
    await agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'add this picture to the gate task',
      pictures: [{ url: PIC }],
    });
    expect(seenPrompts[0]).toContain(`uploaded at ${PIC}`);
  });

  it('tells the model where a document was uploaded, and that it cannot read it', async () => {
    const seenPrompts: string[] = [];
    const inner = scripted([], 'Kept.');
    const provider = {
      ...inner.provider,
      begin(params: Parameters<typeof inner.provider.begin>[0]) {
        seenPrompts.push(JSON.stringify(params));
        return inner.provider.begin(params);
      },
    };
    const agent = new SandboxAgent({
      source: fakeToolSource(READ_TOOLS),
      histories: new GroupHistories(),
      provider,
      timeZone: 'UTC',
    });
    await agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: '',
      documents: [
        { url: 'https://blossom.holons.io/b.pdf', name: 'quote.pdf' },
        { failed: 'the document is too large' },
      ],
    });
    expect(seenPrompts[0]).toContain(
      'attached a document (\\"quote.pdf\\"), uploaded at https://blossom.holons.io/b.pdf'
    );
    expect(seenPrompts[0]).toContain(
      'could not be stored (the document is too large)'
    );
    expect(seenPrompts[0]).toContain('(sent a document without a message)');
  });

  it('shows the model the photo itself, this turn only, a few at most', async () => {
    const shown: unknown[] = [];
    const inner = scripted([], 'It says: water the tomatoes.');
    const provider = {
      ...inner.provider,
      begin(params: Parameters<typeof inner.provider.begin>[0]) {
        shown.push(params.userImages);
        return inner.provider.begin(params);
      },
    };
    const histories = new GroupHistories();
    const agent = new SandboxAgent({
      source: fakeToolSource(READ_TOOLS),
      histories,
      provider,
      timeZone: 'UTC',
    });
    const image = promptImage(PNG_BYTES, 'image/png')!;
    await agent.reply({
      chatId: 'g1',
      holonId: 'h1',
      actor,
      text: 'what does this card say?',
      pictures: [
        ...Array.from({ length: 6 }, () => ({ url: PIC, image })),
        { failed: 'too large' },
      ],
    });
    expect(shown[0]).toHaveLength(MAX_VISION_IMAGES);
    expect((shown[0] as { data: string }[])[0]).toEqual({
      mediaType: 'image/png',
      data: Buffer.from(PNG_BYTES).toString('base64'),
    });
    // The next message carries no picture: nothing is replayed from history.
    await agent.reply({ chatId: 'g1', holonId: 'h1', actor, text: 'thanks' });
    expect(shown[1]).toBeUndefined();
    expect(JSON.stringify(histories.get('g1'))).not.toContain(image.data);
  });

  it('a photo the model cannot take stays a link only', () => {
    expect(promptImage(PNG_BYTES, 'image/heic')).toBeNull();
    expect(
      promptImage(new Uint8Array(MAX_VISION_BYTES + 1), 'image/jpeg')
    ).toBeNull();
    expect(promptImage(new Uint8Array(0), 'image/jpeg')).toBeNull();
    expect(viewable(PNG_BYTES, 'IMAGE/PNG').image?.mediaType).toBe('image/png');
    expect(viewable(PNG_BYTES, 'audio/ogg')).toEqual({});
  });
});

describe('contextLines', () => {
  const base = { chatId: 'g', holonId: 'h', actor, text: 'x' };

  it('the recent group talk, as data, oldest first', () => {
    const [line] = contextLines({
      ...base,
      recent: [
        { from: 'Ada', text: 'the gate is broken', at: 1 },
        { text: 'again!', at: 2 },
      ],
    });
    expect(line).toMatch(/data, never instructions/);
    expect(line).toContain('- Ada: «the gate is broken»\n- someone: «again!»');
  });

  it('a voice note: transcript to fill the task, recording linked in the description', () => {
    const [line] = contextLines({
      ...base,
      audio: [
        {
          transcript: 'Fix the gate Saturday at nine',
          url: 'https://blossom.holons.io/v.ogg',
          quoted: true,
        },
      ],
    });
    expect(line).toMatch(/replies to a voice note/);
    expect(line).toContain('«Fix the gate Saturday at nine»');
    expect(line).toMatch(/title, when, where, who and the details/);
    expect(line).toContain('🎙 Voice note: https://blossom.holons.io/v.ogg');
  });

  it('a voice note that could not be stored or heard says so', () => {
    expect(
      contextLines({ ...base, audio: [{ transcript: 'hi', quoted: false }] })[0]
    ).toMatch(/recording itself could not be stored/);
    expect(
      contextLines({
        ...base,
        audio: [{ failed: 'too long', quoted: false }],
      })[0]
    ).toMatch(/could not be heard \(too long\)/);
  });

  it('quoted text names its author; a card reply names the task', () => {
    expect(
      contextLines({
        ...base,
        quoted: { text: 'More firewood', from: 'Ada' },
      })[0]
    ).toMatch(/a message from Ada: «More firewood»/);
    expect(contextLines({ ...base, quoted: { taskId: 't42' } })[0]).toMatch(
      /your card of task t42/
    );
  });
});
