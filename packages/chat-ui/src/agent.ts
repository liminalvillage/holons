// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Plain-language replies in a group, through `@holons/ai-ui`: its provider
 * and agent loop run over the sandboxed tools, and its turn harness
 * (claim check, write check, one corrective pass) keeps the bot from saying
 * it did something it did not. No NL logic of its own lives here.
 */
import {
  AnthropicProvider,
  claimsCompletedAction,
  correctionHistory,
  correctionPrompt,
  hasSuccessfulWrite,
  hasWriteAttempt,
  looksLikeActionRequest,
  runAgentLoop,
  type HistoryMessage,
  type LLMProvider,
} from '@holons/ai-ui';
import type { SandboxActor } from '../types.js';
import type { GroupHistories } from '../ui/history.js';
import type { Log } from '../utils/logger.js';
import { createSandboxSession } from './sandboxDispatch.js';
import type { ToolSource } from './toolSource.js';

export const SYSTEM_PROMPT =
  'You are the Holons assistant inside a WhatsApp group. The group is one ' +
  'holon (a community workspace): its tasks, shopping, calendar, expenses, ' +
  "library, roles and more. Every tool already acts on THIS group's holon; " +
  'you cannot reach any other holon, and you never ask which holon. Call a ' +
  'tool whenever someone asks for an action or for information; never invent ' +
  'results, ids or members. Look records up before changing them. Reply in ' +
  'the language the person wrote in, briefly, as plain WhatsApp text (no ' +
  'markdown tables or headings; *bold* sparingly). If a request needs ' +
  'something you cannot do here, say so plainly.';

export interface ReplyInput {
  chatId: string;
  holonId: string;
  holonName?: string;
  actor: SandboxActor;
  text: string;
}

export class SandboxAgent {
  constructor(
    private readonly deps: {
      source: ToolSource;
      histories: GroupHistories;
      provider?: LLMProvider;
      model?: string;
      timeZone: string;
      log?: Log;
    }
  ) {}

  private provider(): LLMProvider {
    return (
      this.deps.provider ??
      new AnthropicProvider({ model: this.deps.model, effort: 'low' })
    );
  }

  private preamble(input: ReplyInput, now = new Date()): string {
    const local = new Intl.DateTimeFormat('en-CA', {
      timeZone: this.deps.timeZone,
      dateStyle: 'full',
      timeStyle: 'short',
    }).format(now);
    return (
      `Group holon: ${input.holonName ? `"${input.holonName}" ` : ''}(${input.holonId}). ` +
      `Speaking: ${input.actor.name ?? 'a member'}${input.actor.isAdmin ? ' (group admin)' : ''}, ` +
      `member id ${input.actor.id}. ` +
      `Now: ${local} (${this.deps.timeZone}); write dates as naive local ISO timestamps.`
    );
  }

  async reply(input: ReplyInput): Promise<string> {
    const session = createSandboxSession({
      source: this.deps.source,
      holonId: input.holonId,
      actor: input.actor,
      onToolCall: (name, outcome) =>
        this.deps.log?.debug('tool', { name, outcome }),
    });
    const provider = this.provider();
    const history = this.deps.histories.get(input.chatId);
    const preamble = this.preamble(input);

    const run = async (prompt: string, past: HistoryMessage[]) => {
      const texts: string[] = [];
      const result = await runAgentLoop({
        provider,
        tools: session.tools,
        dispatch: session.dispatch,
        system: SYSTEM_PROMPT,
        prompt,
        history: past,
        maxIterations: 8,
        sequential: true,
        onText: t => {
          if (t.trim()) texts.push(t.trim());
        },
      });
      return texts[texts.length - 1] ?? result.text.trim();
    };

    let reply = await run(`${preamble}\n\nMessage: ${input.text}`, history);
    const claimed =
      claimsCompletedAction(reply) && !hasSuccessfulWrite(session.audit);
    const dodged =
      looksLikeActionRequest(input.text) &&
      !hasWriteAttempt(session.audit) &&
      !reply.trimEnd().endsWith('?');
    if (claimed || dodged) {
      this.deps.log?.info('Corrective pass', {
        reason: claimed ? 'claimed' : 'no_write',
      });
      reply = await run(
        `${preamble}\n\n${correctionPrompt(session.audit, claimed ? 'claimed' : 'no_write')}`,
        correctionHistory(history, input.text, reply)
      );
    }
    this.deps.histories.record(input.chatId, input.text, reply);
    return reply;
  }
}
