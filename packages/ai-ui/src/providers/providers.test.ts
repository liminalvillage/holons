import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { AnthropicProvider } from './anthropic.js';
import { OpenAICompatProvider } from './openai-compat.js';
import { runAgentLoop } from './loop.js';
import type { AgentTool, HistoryMessage, ToolCall } from './types.js';

const TOOLS: AgentTool[] = [
  {
    name: 'task_create',
    description: 'Create a task',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    },
  },
];

describe('LLM provider normalization', () => {
  it('Anthropic tool_use → neutral ToolCall, then end_turn', async () => {
    let turn = 0;
    const requests: Record<string, any>[] = [];
    const fakeClient = {
      beta: { messages: {
        create: async (req: Record<string, any>) => {
          requests.push({ ...req, messages: [...req.messages] });
          turn++;
          if (turn === 1) {
            return {
              stop_reason: 'tool_use',
              content: [
                { type: 'text', text: 'ok' },
                {
                  type: 'tool_use',
                  id: 'a1',
                  name: 'task_create',
                  input: { title: 'roof' },
                },
              ],
            };
          }
          return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] };
        },
      } },
    } as unknown as Anthropic;

    const provider = new AnthropicProvider({ client: fakeClient });
    const seen: ToolCall[] = [];
    const res = await runAgentLoop({
      provider,
      tools: TOOLS,
      system: 's',
      prompt: 'make a task',
      onToolCall: (c) => seen.push(c),
      dispatch: async (c) => ({ id: c.id, content: '{"ok":true}', isError: false }),
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ name: 'task_create', input: { title: 'roof' } });
    expect(res.text).toContain('done');
    expect(res.iterations).toBe(2);
    const req = requests[0];
    expect(req.model).toBe('claude-opus-5-5');
    expect(req.output_config).toEqual({ effort: 'medium' });
    expect(req.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(req.tools.map((x: { name: string }) => x.name)).toEqual(['task_create']);
    // The second turn sends the assistant turn back whole, then the result.
    expect(requests[1].messages.map((m: { role: string }) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
    ]);
  });

  it('OpenAI-compatible tool_calls → neutral ToolCall, then stop', async () => {
    let turn = 0;
    const fetchImpl = (async () => {
      turn++;
      const body =
        turn === 1
          ? {
              choices: [
                {
                  finish_reason: 'tool_calls',
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'o1',
                        function: {
                          name: 'task_create',
                          arguments: '{"title":"roof"}',
                        },
                      },
                    ],
                  },
                },
              ],
            }
          : {
              choices: [
                { finish_reason: 'stop', message: { role: 'assistant', content: 'done' } },
              ],
            };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;

    const provider = new OpenAICompatProvider({
      baseUrl: 'http://localhost:1234/v1',
      model: 'local',
      fetchImpl,
    });
    const seen: ToolCall[] = [];
    const res = await runAgentLoop({
      provider,
      tools: TOOLS,
      system: 's',
      prompt: 'make a task',
      onToolCall: (c) => seen.push(c),
      dispatch: async (c) => ({ id: c.id, content: '{"ok":true}', isError: false }),
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ name: 'task_create', input: { title: 'roof' } });
    expect(res.text).toContain('done');
    expect(res.iterations).toBe(2);
  });

  it('replays history ahead of the fresh prompt on both providers', async () => {
    const history: HistoryMessage[] = [
      { role: 'user', content: 'create a task called roof' },
      { role: 'assistant', content: 'Created task "roof".' },
    ];

    let anthropicMessages: Anthropic.Beta.BetaMessageParam[] = [];
    const fakeClient = {
      beta: { messages: {
        create: async (req: { messages: Anthropic.Beta.BetaMessageParam[] }) => {
          anthropicMessages = [...req.messages];
          return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] };
        },
      } },
    } as unknown as Anthropic;
    await runAgentLoop({
      provider: new AnthropicProvider({ client: fakeClient }),
      tools: [],
      system: 's',
      prompt: 'add me to it',
      history,
      dispatch: async (c) => ({ id: c.id, content: '', isError: false }),
    });
    expect(anthropicMessages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
    ]);
    expect(anthropicMessages[2].content).toBe('add me to it');

    let openaiMessages: { role: string; content?: string | null }[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      openaiMessages = (JSON.parse(String(init.body)) as {
        messages: { role: string; content?: string | null }[];
      }).messages;
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    await runAgentLoop({
      provider: new OpenAICompatProvider({
        baseUrl: 'http://localhost:1234/v1',
        model: 'local',
        fetchImpl,
      }),
      tools: [],
      system: 's',
      prompt: 'add me to it',
      history,
      dispatch: async (c) => ({ id: c.id, content: '', isError: false }),
    });
    expect(openaiMessages.map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);
    expect(openaiMessages[3].content).toBe('add me to it');
  });
});

describe('pictures with the prompt', () => {
  const images = [{ mediaType: 'image/png' as const, data: 'aGVsbG8=' }];

  it('Anthropic: image blocks before the text, on the fresh prompt only', async () => {
    let messages: Anthropic.Beta.BetaMessageParam[] = [];
    const fakeClient = {
      beta: { messages: {
        create: async (req: { messages: Anthropic.Beta.BetaMessageParam[] }) => {
          messages = [...req.messages];
          return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'a card' }] };
        },
      } },
    } as unknown as Anthropic;
    await runAgentLoop({
      provider: new AnthropicProvider({ client: fakeClient }),
      tools: [],
      system: 's',
      prompt: 'what does this say?',
      history: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }],
      images,
      dispatch: async (c) => ({ id: c.id, content: '', isError: false }),
    });
    expect(messages[0].content).toBe('hi');
    expect(messages[2].content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
      { type: 'text', text: 'what does this say?' },
    ]);
  });

  it('Anthropic: no pictures keeps the prompt a plain string', async () => {
    let messages: Anthropic.Beta.BetaMessageParam[] = [];
    const fakeClient = {
      beta: { messages: {
        create: async (req: { messages: Anthropic.Beta.BetaMessageParam[] }) => {
          messages = [...req.messages];
          return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] };
        },
      } },
    } as unknown as Anthropic;
    await runAgentLoop({
      provider: new AnthropicProvider({ client: fakeClient }),
      tools: [],
      system: 's',
      prompt: 'hello',
      images: [],
      dispatch: async (c) => ({ id: c.id, content: '', isError: false }),
    });
    expect(messages[0].content).toBe('hello');
  });

  it('OpenAI-compatible: data-URI image parts before the text', async () => {
    let sent: { role: string; content?: unknown }[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent = (JSON.parse(String(init.body)) as { messages: { role: string; content?: unknown }[] }).messages;
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    await runAgentLoop({
      provider: new OpenAICompatProvider({ baseUrl: 'http://localhost:1234/v1', model: 'local', fetchImpl }),
      tools: [],
      system: 's',
      prompt: 'what does this say?',
      images,
      dispatch: async (c) => ({ id: c.id, content: '', isError: false }),
    });
    expect(sent[1].content).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
      { type: 'text', text: 'what does this say?' },
    ]);
  });
});

describe('sequential dispatch', () => {
  it('runs a turn\'s tool calls one after another in emitted order', async () => {
    let turn = 0;
    const fakeClient = {
      beta: { messages: {
        create: async () => {
          turn++;
          if (turn === 1) {
            return {
              stop_reason: 'tool_use',
              content: [
                { type: 'tool_use', id: 'a', name: 'task_create', input: { title: 'x' } },
                { type: 'tool_use', id: 'b', name: 'task_add_participant', input: { taskRef: 'x' } },
              ],
            };
          }
          return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ready' }] };
        },
      } },
    } as unknown as Anthropic;
    const order: string[] = [];
    let inFlight = 0;
    let overlapped = false;
    await runAgentLoop({
      provider: new AnthropicProvider({ client: fakeClient }),
      tools: TOOLS,
      system: 's',
      prompt: 'p',
      sequential: true,
      dispatch: async (c) => {
        inFlight++;
        if (inFlight > 1) overlapped = true;
        await new Promise((r) => setTimeout(r, c.name === 'task_create' ? 15 : 1));
        order.push(c.name);
        inFlight--;
        return { id: c.id, content: 'staged', isError: false };
      },
    });
    expect(overlapped).toBe(false);
    expect(order).toEqual(['task_create', 'task_add_participant']);
  });
});
