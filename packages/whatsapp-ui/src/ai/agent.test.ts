// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import type {
  HistoryMessage,
  LLMProvider,
  ToolResult,
  TurnOutput,
} from '@holons/ai-ui';
import { fakeToolSource } from '../testing.js';
import { GroupHistories } from '../ui/history.js';
import { SandboxAgent } from './agent.js';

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
    expect(reply).toBe('I could not do that here.');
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
});
