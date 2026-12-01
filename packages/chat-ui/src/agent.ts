// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Plain-language replies in a group, through `@holons/ai-ui`: its provider
 * and agent loop run over the sandboxed tools, and its turn harness
 * (claim check, write check, one corrective pass) keeps the bot from saying
 * it did something it did not. No NL logic of its own lives here.
 *
 * The answer is a `ChatReply`: text plus the images the turn may show (see
 * TurnMedia) — the same for every chat transport.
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
import type { ChatReply } from './media/reply.js';
import { TurnMedia } from './media/turnMedia.js';
import type { GroupHistories } from './history.js';
import { createSandboxSession } from './sandbox.js';
import type { ToolSource } from './toolSource.js';
import type { Log, SandboxActor } from './types.js';

/**
 * The system prompt for a group on one chat surface ("WhatsApp", "Signal").
 * `emphasis`: whether the surface renders *bold* (WhatsApp does; the Signal
 * bot sends plain text).
 */
export function systemPrompt(
  surface: string,
  emphasis = true,
  opts: { autoAttach?: boolean; boards?: boolean } = {}
): string {
  return (
    `You are the Holons assistant inside a ${surface} group. The group is one ` +
    'holon (a community workspace): its tasks, shopping, calendar, expenses, ' +
    "library, roles and more. Every tool already acts on THIS group's holon; " +
    'you cannot reach any other holon, and you never ask which holon. Call a ' +
    'tool whenever someone asks for an action or for information; never invent ' +
    'results, ids or members. Look records up before changing them. Reply in ' +
    `the language the person wrote in, briefly, as plain ${surface} text (no ` +
    (emphasis
      ? 'markdown tables or headings; *bold* sparingly). '
      : 'markdown at all: no asterisks, tables or headings). ') +
    'If a request needs ' +
    'something you cannot do here, say so plainly. ' +
    'Pictures: ' +
    (opts.autoAttach === false
      ? 'attach a picture only when someone asks to see it; '
      : 'the picture of the one record your reply is about is attached automatically; ') +
    'use attach_picture to show specific pictures you looked up, ' +
    'and send_qr_code to send a link as a QR code. ' +
    (opts.boards
      ? 'To show the task list, the calendar or the roles, use send_task_board, ' +
        'send_calendar or send_roles (an image) instead of a long text list. '
      : '') +
    'When the member sent a ' +
    'photo, its hosted URL is in the context: use it as the picture field when ' +
    'they ask to add it to something. Never paste picture URLs into the text.'
  );
}

/** Kept for callers that predate multi-surface prompts. */
export const SYSTEM_PROMPT = systemPrompt('WhatsApp');

/** A photo that came with the message. */
export type InboundPicture =
  | { url: string }
  /** Received but could not be stored (why, in plain words). */
  | { failed: string };

export interface ReplyInput {
  chatId: string;
  holonId: string;
  holonName?: string;
  actor: SandboxActor;
  text: string;
  /** Photos sent with the message. */
  pictures?: InboundPicture[];
  /** Re-check, before any write, that the sender is still in the group. */
  stillMember?: () => Promise<boolean>;
}

export interface SandboxAgentDeps {
  source: ToolSource;
  histories: GroupHistories;
  /** Chat surface named in the prompt ("WhatsApp", "Signal"). */
  surface?: string;
  /** The surface renders *bold* (default true). */
  emphasis?: boolean;
  provider?: LLMProvider;
  model?: string;
  timeZone: string;
  /** Web dashboard base (DASHBOARD_ADDRESS) for links and QR codes. */
  dashboardUrl?: string;
  renderQr?: (text: string) => Promise<Uint8Array>;
  /** Attach a looked-up record's picture unasked (CHAT_AUTO_ATTACH_PICTURES, default true). */
  autoAttachPictures?: boolean;
  /** Offer the rendered boards (task list, calendar, roles); default true. */
  boards?: boolean;
  /** SVG → PNG override for the boards (tests). */
  renderBoard?: (svg: string) => Promise<Uint8Array>;
  log?: Log;
}

/** Now as a naive local ISO timestamp (`2026-11-29T15:02:00`) in a timezone. */
export function localIso(timeZone: string, now = new Date()): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map(p => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export class SandboxAgent {
  private readonly system: string;

  constructor(private readonly deps: SandboxAgentDeps) {
    this.system = systemPrompt(
      deps.surface ?? 'WhatsApp',
      deps.emphasis ?? true,
      {
        autoAttach: deps.autoAttachPictures ?? true,
        boards: deps.boards ?? true,
      }
    );
  }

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
    const lines = [
      `Group holon: ${input.holonName ? `"${input.holonName}" ` : ''}(${input.holonId}). ` +
        `Speaking: ${input.actor.name ?? 'a member'}${input.actor.isAdmin ? ' (group admin)' : ''}, ` +
        `member id ${input.actor.id}. ` +
        `Now: ${local} (${this.deps.timeZone}); write dates as naive local ISO timestamps.`,
    ];
    if (this.deps.dashboardUrl)
      lines.push(
        `Dashboard link for this holon: ${this.deps.dashboardUrl.replace(/\/+$/, '')}/${input.holonId}/`
      );
    for (const p of input.pictures ?? []) {
      lines.push(
        'url' in p
          ? `The member attached a photo, uploaded at ${p.url} (use this URL as the picture field to add it to a record).`
          : `The member attached a photo but it could not be stored (${p.failed}); tell them if they wanted it saved.`
      );
    }
    return lines.join('\n');
  }

  async reply(input: ReplyInput): Promise<ChatReply> {
    const media = new TurnMedia({
      autoAttach: this.deps.autoAttachPictures ?? true,
    });
    for (const p of input.pictures ?? [])
      if ('url' in p) media.addInbound(p.url);
    const session = createSandboxSession({
      source: this.deps.source,
      holonId: input.holonId,
      actor: input.actor,
      media,
      ...((this.deps.boards ?? true)
        ? {
            boards: {
              holonName: input.holonName ?? input.holonId,
              nowLocal: () => localIso(this.deps.timeZone),
              ...(this.deps.renderBoard
                ? { render: this.deps.renderBoard }
                : {}),
            },
          }
        : {}),
      ...(input.stillMember ? { stillMember: input.stillMember } : {}),
      renderQr: this.deps.renderQr,
      onToolCall: (name, outcome) =>
        this.deps.log?.debug('tool', { name, outcome }),
    });
    const provider = this.provider();
    const history = this.deps.histories.get(input.chatId);
    const preamble = this.preamble(input);
    const said =
      input.text ||
      (input.pictures?.length ? '(sent a photo without a message)' : '');

    const run = async (prompt: string, past: HistoryMessage[]) => {
      const texts: string[] = [];
      const result = await runAgentLoop({
        provider,
        tools: session.tools,
        dispatch: session.dispatch,
        system: this.system,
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

    let reply = await run(`${preamble}\n\nMessage: ${said}`, history);
    const claimed =
      claimsCompletedAction(reply) && !hasSuccessfulWrite(session.audit);
    const dodged =
      looksLikeActionRequest(said) &&
      !hasWriteAttempt(session.audit) &&
      !reply.trimEnd().endsWith('?');
    if (claimed || dodged) {
      this.deps.log?.info('Corrective pass', {
        reason: claimed ? 'claimed' : 'no_write',
      });
      reply = await run(
        `${preamble}\n\n${correctionPrompt(session.audit, claimed ? 'claimed' : 'no_write')}`,
        correctionHistory(history, said, reply)
      );
    }
    const images = media.images();
    this.deps.histories.record(
      input.chatId,
      input.pictures?.length ? `${said} [photo attached]` : said,
      images.length ? `${reply} [${images.length} picture(s) shown]` : reply
    );
    return { text: reply, images };
  }
}
