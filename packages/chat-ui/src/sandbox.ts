// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The sandbox between the agent and the tools. For one group, one sender:
 * the agent is shown only the tools `@holons/core/sandbox` admits (holon
 * fields hidden), and every call it makes is re-checked and pinned to the
 * group's holon server-side before it reaches a tool — whatever the model
 * asks for, it cannot touch another holon. The acting member's key goes
 * along, so completion, approval and voting tools act for that member only
 * (admins may name someone else; see `attributeToolCall`).
 *
 * Before any write, `stillMember` (when given) re-checks that the sender
 * is still in the group — a member who just left cannot write through a
 * stale roster.
 *
 * With a `TurnMedia`, the chat UI tools (attach a picture, send a QR code,
 * the rendered boards) are offered too and answered locally, and every
 * successful tool result is read for record pictures — the only pictures
 * the reply may then carry.
 */
import {
  sandboxTools,
  scopeToolCall,
  type SandboxTool,
} from '@holons/core/sandbox';
import {
  isWriteTool,
  type AgentTool,
  type ToolAudit,
  type ToolCall,
  type ToolDispatcher,
  type ToolResult,
} from '@holons/ai-ui';
import { BOARD_TOOLS, isBoardTool, runBoardTool } from './media/boardTools.js';
import type { TurnMedia } from './media/turnMedia.js';
import {
  CHAT_UI_TOOLS,
  isChatUiTool,
  runChatUiTool,
  renderQrPng,
} from './media/uiTools.js';
import type { SandboxActor } from './types.js';
import type { ToolSource } from './toolSource.js';

export interface SandboxSession {
  tools: AgentTool[];
  dispatch: ToolDispatcher;
  /** Every dispatched call and its outcome (for the turn harness). */
  audit: ToolAudit[];
  /**
   * The holon's language (its settings), for the words on rendered images;
   * 'en' when it cannot be read. Read once per session.
   */
  language(): Promise<string>;
}

export interface BoardOptions {
  holonName: string;
  /** The group's IANA timezone: boards read stored times on its clock. */
  timeZone?: string;
  /** The current instant (tests pin it). */
  now?: () => Date;
  /** SVG → PNG override (tests). */
  render?: (svg: string) => Promise<Uint8Array>;
  /** Image theme (default dark). */
  theme?: 'dark' | 'light';
}

const LENS_READER = 'lens_get_all';

function parseItems(content: string): unknown[] {
  try {
    const parsed = JSON.parse(content) as { items?: unknown };
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

export function createSandboxSession(input: {
  source: ToolSource;
  holonId: string;
  actor: SandboxActor;
  /** This turn's pictures; enables the chat UI tools. */
  media?: TurnMedia;
  /** Rendered boards (needs `media` and a lens reader in the source). */
  boards?: BoardOptions;
  /** Re-check, before a write, that the sender is still in the group. */
  stillMember?: () => Promise<boolean>;
  /** QR renderer override (tests). */
  renderQr?: (text: string) => Promise<Uint8Array>;
  /**
   * Send the speaker a private link code (the chat sandbox's `/linkcode me`
   * or, for `group`, `/linkcode`); offers `link_code_create`. Acts for the
   * speaker only and returns what to tell them — never the code.
   */
  linkCode?: (scope: 'person' | 'group') => Promise<string>;
  onToolCall?: (name: string, outcome: 'ok' | 'error' | 'refused') => void;
}): SandboxSession {
  const { source, holonId, actor, media } = input;
  const byName = new Map<string, SandboxTool>(
    source.tools.map(t => [t.name, t])
  );
  const visible = sandboxTools(source.tools, { isAdmin: actor.isAdmin });
  const audit: ToolAudit[] = [];
  const scopedActor = { isAdmin: actor.isAdmin, id: actor.id };
  const boards =
    media && input.boards && byName.has(LENS_READER) ? input.boards : null;

  const readLens = async (lens: string): Promise<unknown[]> => {
    const scoped = scopeToolCall(
      byName.get(LENS_READER),
      { lens },
      holonId,
      scopedActor
    );
    if (!scoped.ok) throw new Error(scoped.error);
    const res = await source.call(LENS_READER, scoped.input, actor);
    if (res.isError) throw new Error(res.content.slice(0, 200));
    return parseItems(res.content);
  };

  let languageRead: Promise<string> | null = null;
  const language = (): Promise<string> =>
    (languageRead ??= byName.has(LENS_READER)
      ? readLens('settings')
          .then(items => {
            for (const item of items) {
              const lang = (item as { language?: unknown } | null)?.language;
              if (typeof lang === 'string' && lang.trim()) return lang.trim();
            }
            return 'en';
          })
          .catch(() => 'en')
      : Promise.resolve('en'));

  const dispatch: ToolDispatcher = async (
    call: ToolCall
  ): Promise<ToolResult> => {
    if (input.linkCode && call.name === LINK_CODE_TOOL.name) {
      let content: string;
      let ok = true;
      try {
        const scope =
          (call.input as { scope?: unknown } | null)?.scope === 'group'
            ? 'group'
            : 'person';
        content = await input.linkCode(scope);
      } catch (err) {
        ok = false;
        content = `error: could not make a link code (${String(err).slice(0, 200)})`;
      }
      audit.push({ name: call.name, ok });
      input.onToolCall?.(call.name, ok ? 'ok' : 'error');
      return { id: call.id, content, isError: !ok };
    }
    if (media && isChatUiTool(call.name)) {
      const res = await runChatUiTool(
        call,
        media,
        input.renderQr ?? renderQrPng
      );
      audit.push({ name: call.name, ok: !res.isError });
      input.onToolCall?.(call.name, res.isError ? 'refused' : 'ok');
      return res;
    }
    if (media && boards && isBoardTool(call.name)) {
      const res = await runBoardTool(call, {
        ...boards,
        media,
        readLens,
        language,
      });
      audit.push({ name: call.name, ok: !res.isError });
      input.onToolCall?.(call.name, res.isError ? 'error' : 'ok');
      return res;
    }
    const scoped = scopeToolCall(
      byName.get(call.name),
      call.input,
      holonId,
      scopedActor
    );
    if (!scoped.ok) {
      audit.push({ name: call.name, ok: false });
      input.onToolCall?.(call.name, 'refused');
      return {
        id: call.id,
        content: `refused: ${scoped.error}`,
        isError: true,
      };
    }
    if (input.stillMember && isWriteTool(call.name)) {
      let member = false;
      try {
        member = await input.stillMember();
      } catch {
        member = false;
      }
      if (!member) {
        audit.push({ name: call.name, ok: false });
        input.onToolCall?.(call.name, 'refused');
        return {
          id: call.id,
          content:
            'refused: the person asking is no longer a member of this group',
          isError: true,
        };
      }
    }
    const res = await source.call(call.name, scoped.input, actor);
    audit.push({ name: call.name, ok: !res.isError });
    input.onToolCall?.(call.name, res.isError ? 'error' : 'ok');
    if (media && !res.isError) media.observeToolResult(res.content);
    return { id: call.id, content: res.content, isError: res.isError };
  };

  const tools: AgentTool[] = visible.map(t => ({
    name: t.name,
    description: t.description ?? '',
    inputSchema: t.inputSchema,
  }));
  if (media) {
    for (const t of CHAT_UI_TOOLS) if (!byName.has(t.name)) tools.push(t);
    if (boards)
      for (const t of BOARD_TOOLS) if (!byName.has(t.name)) tools.push(t);
  }
  if (input.linkCode && !byName.has(LINK_CODE_TOOL.name))
    tools.push(LINK_CODE_TOOL);
  return { tools, dispatch, audit, language };
}

/**
 * A one-time link code for the speaker, sent to them privately; the tool
 * result only says what happened. `person` (default): link their account
 * here with their Telegram account. `group`: link this group's holon with a
 * group on another app (group admins who are holon admins). A "create" name,
 * so the turn harness counts it as the action it is.
 */
export const LINK_CODE_TOOL: AgentTool = {
  name: 'link_code_create',
  description:
    'When the person speaking asks to link (connect, bridge, merge) their account here with their ' +
    'Telegram account — or their other accounts — call this with scope "person". When a group admin asks to ' +
    'link this group with a group on another app (WhatsApp, Signal, Telegram), call it with scope "group". ' +
    'It sends THEM a one-time code in a private message, which they send to the other bot as ' +
    '/linkcode <code>. Acts only for the speaker. Never ask for or repeat the code in the group; relay ' +
    'the result in one short line.',
  inputSchema: {
    type: 'object',
    properties: {
      scope: {
        type: 'string',
        enum: ['person', 'group'],
        description:
          "person (default): link my accounts; group: link this group to another app's group.",
      },
    },
  },
};
