// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * When the assistant takes part in a group conversation without being
 * @mentioned. The rule is the same on every transport:
 *
 * - **Sure**: an @mention, a reply to the bot, or a typed command (the
 *   transport says so), or the member the bot just asked a question
 *   answering it.
 * - **Maybe**: the message names the assistant in plain text ("holons,
 *   what's left on the list?"), or it comes shortly after the bot spoke,
 *   while the exchange may still be going on. A small model reads the
 *   recent conversation and decides; when unsure, or when it cannot be
 *   asked, the bot stays quiet.
 * - Everything else: silence.
 *
 * Talking ABOUT the assistant, or to each other right after it spoke, is
 * not talking to it: staying out of the way is the default.
 */

import { completeJSON, createClaude, type AIEnv } from '@holons/core/ai';
import type { RecentMessage } from './recent.js';

/** How long after the bot spoke a plain message may still continue the exchange. */
export const FOLLOW_WINDOW_MS = 3 * 60 * 1000;
/** How long a question the bot asked waits for a plain (unmentioned) answer. */
export const ANSWER_WINDOW_MS = 5 * 60 * 1000;
/** The model that decides "is this for the assistant?" (cheap, fast). */
export const ADDRESS_JUDGE_MODEL = 'claude-haiku-5-5';

/** What the judge sees: the recent conversation, what the bot last said, the new message. */
export interface AddressQuestion {
  /** The names the assistant answers to. */
  names: readonly string[];
  /** Why it is asked: the assistant was named, or the exchange may go on. */
  reason: 'named' | 'following';
  /** What members said lately, oldest first. */
  recent: readonly RecentMessage[];
  /** The bot's last words in this group, if it spoke within the window. */
  lastReply?: { text: string; to?: string };
  from?: string;
  text: string;
}

/** True when the message is meant for the assistant. Never throws: false when unsure. */
export type AddressJudge = (q: AddressQuestion) => Promise<boolean>;

const fold = (s: string): string =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The names a bot answers to in text, from its username and any configured
 * names: `HolonsBot` → `holonsbot`, `holons`; `Hubs_Network_bot` →
 * `hubs_network_bot`, `hubs network`. Names shorter than 3 letters are
 * dropped (too easy to say by chance).
 */
export function assistantNames(
  ...given: ReadonlyArray<string | null | undefined>
): string[] {
  const out = new Set<string>();
  for (const raw of given) {
    for (const part of String(raw ?? '').split(',')) {
      const name = fold(part.trim().replace(/^@/, ''));
      if (!name) continue;
      out.add(name);
      const bare = name.replace(/[_\s-]*bot$/, '');
      if (bare && bare !== name) out.add(bare);
      const spaced = bare.replace(/[_-]+/g, ' ').trim();
      if (spaced && spaced !== bare) out.add(spaced);
    }
  }
  return [...out].filter(n => n.length >= 3);
}

/** Whether the text names the assistant as a word of its own (case and accents aside). */
export function namesAssistant(
  text: string,
  names: readonly string[]
): boolean {
  const t = fold(String(text ?? ''));
  if (!t) return false;
  return names.some(name => {
    const n = fold(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return n
      ? new RegExp(`(^|[^\\p{L}\\p{N}_])${n}($|[^\\p{L}\\p{N}_])`, 'u').test(t)
      : false;
  });
}

interface Exchange {
  at: number;
  /** Who the bot answered (any of their ids). */
  to: string[];
  toName?: string;
  text: string;
  /** The bot asked them something: their next word is the answer. */
  asked: boolean;
}

export interface GroupAttentionOptions {
  /** The names the assistant answers to in text (see `assistantNames`). */
  names: readonly string[];
  /** Absent: only sure cases are answered. */
  judge?: AddressJudge;
  followWindowMs?: number;
  answerWindowMs?: number;
  now?: () => number;
}

/** The kind of attention a message gets before any model is asked. */
export type Attention = 'sure' | 'maybe' | 'no';

/**
 * Per group: when the bot last spoke and to whom, and whether a plain
 * message belongs to the exchange. Memory only, per process.
 */
export class GroupAttention {
  private readonly exchanges = new Map<string, Exchange>();
  private readonly follow: number;
  private readonly answer: number;
  private readonly now: () => number;
  readonly names: readonly string[];

  constructor(private readonly opts: GroupAttentionOptions) {
    this.names = opts.names;
    this.follow = opts.followWindowMs ?? FOLLOW_WINDOW_MS;
    this.answer = opts.answerWindowMs ?? ANSWER_WINDOW_MS;
    this.now = opts.now ?? Date.now;
  }

  /** The bot answered `to` in `chatId` with `text`. */
  spoke(
    chatId: string,
    to: readonly string[],
    text: string,
    opts: { toName?: string; asked?: boolean } = {}
  ): void {
    this.exchanges.set(chatId, {
      at: this.now(),
      to: [...to],
      ...(opts.toName ? { toName: opts.toName } : {}),
      text,
      asked: opts.asked ?? /\?\s*$/.test(text),
    });
  }

  /** Forget the exchange (a new addressed turn starts). */
  reset(chatId: string): void {
    this.exchanges.delete(chatId);
  }

  private exchange(chatId: string): Exchange | null {
    const e = this.exchanges.get(chatId);
    if (!e) return null;
    if (this.now() - e.at >= Math.max(this.follow, this.answer)) {
      this.exchanges.delete(chatId);
      return null;
    }
    return e;
  }

  /** The sender is the member the bot just asked a question, within the answer window. */
  expectsAnswer(chatId: string, senderIds: readonly string[]): boolean {
    const e = this.exchange(chatId);
    return Boolean(
      e?.asked &&
      this.now() - e.at < this.answer &&
      senderIds.some(id => e.to.includes(id))
    );
  }

  /** Sure, maybe (a model decides) or no, for a message the transport did not see addressed. */
  attention(
    chatId: string,
    senderIds: readonly string[],
    text: string
  ): Attention {
    if (this.expectsAnswer(chatId, senderIds)) return 'sure';
    if (!String(text ?? '').trim()) return 'no';
    if (namesAssistant(text, this.names)) return 'maybe';
    const e = this.exchange(chatId);
    if (e && this.now() - e.at < this.follow) return 'maybe';
    return 'no';
  }

  /**
   * For a 'maybe' message: ask the judge. False without a judge, on any
   * failure, and when the judge is unsure.
   */
  async decide(
    chatId: string,
    input: {
      text: string;
      from?: string;
      senderIds: readonly string[];
      recent: readonly RecentMessage[];
    }
  ): Promise<boolean> {
    const judge = this.opts.judge;
    if (!judge) return false;
    const e = this.exchange(chatId);
    const following = e && this.now() - e.at < this.follow;
    try {
      return await judge({
        names: this.names,
        reason: namesAssistant(input.text, this.names) ? 'named' : 'following',
        recent: input.recent,
        ...(following
          ? {
              lastReply: {
                text: e.text,
                ...(e.toName ? { to: e.toName } : {}),
              },
            }
          : {}),
        ...(input.from ? { from: input.from } : {}),
        text: input.text,
      });
    } catch {
      return false;
    }
  }
}

const JUDGE_SYSTEM = `You watch a group chat for an AI assistant and decide whether the LATEST message is meant for the assistant.

Answer true only when the latest message clearly:
- asks the assistant something or tells it to do something, or
- answers or continues what the assistant just said to that person.

Answer false when people talk about the assistant, talk to each other, react ("lol", "thanks all", emoji), or when you are not sure. Being quiet is always better than interrupting.`;

const JUDGE_SCHEMA = {
  type: 'object',
  properties: { forAssistant: { type: 'boolean' } },
  required: ['forAssistant'],
  additionalProperties: false,
};

/** The prompt the judge reads (exported for tests). */
export function judgePrompt(q: AddressQuestion): string {
  const lines: string[] = [];
  lines.push(
    `The assistant is called: ${q.names.join(', ') || 'the assistant'}.`
  );
  if (q.recent.length) {
    lines.push('', 'Recent messages, oldest first:');
    for (const m of q.recent.slice(-12))
      lines.push(`- ${m.from ?? 'someone'}: ${m.text}`);
  }
  if (q.lastReply)
    lines.push(
      '',
      `The assistant last said${q.lastReply.to ? ` (to ${q.lastReply.to})` : ''}: ${q.lastReply.text.slice(0, 600)}`
    );
  lines.push('', `LATEST message, from ${q.from ?? 'someone'}: ${q.text}`);
  lines.push(
    '',
    q.reason === 'named'
      ? 'The latest message names the assistant. Is it speaking TO the assistant?'
      : 'The assistant spoke a moment ago. Is the latest message for the assistant?'
  );
  return lines.join('\n');
}

/**
 * The judge, on Claude through `@holons/core/ai` (the process's
 * ANTHROPIC_API_KEY). Model: HOLONS_ADDRESS_MODEL, else Haiku. Null when no
 * key is configured (then only sure cases are answered).
 */
export function claudeAddressJudge(env: AIEnv): AddressJudge | null {
  if (!String(env.ANTHROPIC_API_KEY ?? '').trim()) return null;
  const client = createClaude(env);
  const model = env.HOLONS_ADDRESS_MODEL?.trim() || ADDRESS_JUDGE_MODEL;
  return async q => {
    try {
      const { output } = await completeJSON({
        client,
        model,
        system: JUDGE_SYSTEM,
        effort: 'low',
        maxTokens: 2000,
        schema: JUDGE_SCHEMA,
        user: judgePrompt(q),
      });
      return (output as { forAssistant?: unknown })?.forAssistant === true;
    } catch {
      return false;
    }
  };
}

/**
 * How a bot process takes part in group conversation, from its env: the
 * names it answers to (CHAT_ASSISTANT_NAMES, comma-separated, plus the
 * transport's own `extra` names such as the bot's username; default
 * "Holons") and the judge (off with CHAT_FOLLOW=off, or without a key).
 */
export function chatAttention(
  env: AIEnv,
  ...extra: ReadonlyArray<string | null | undefined>
): { names: string[]; judge: AddressJudge | null } {
  return {
    names: assistantNames(
      env.CHAT_ASSISTANT_NAMES?.trim() || 'Holons',
      ...extra
    ),
    judge:
      String(env.CHAT_FOLLOW ?? '')
        .trim()
        .toLowerCase() === 'off'
        ? null
        : claudeAddressJudge(env),
  };
}
