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
}

export interface BoardOptions {
  holonName: string;
  /** Now as a naive local ISO timestamp in the group's timezone. */
  nowLocal(): string;
  /** SVG → PNG override (tests). */
  render?: (svg: string) => Promise<Uint8Array>;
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

  const dispatch: ToolDispatcher = async (
    call: ToolCall
  ): Promise<ToolResult> => {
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
      const res = await runBoardTool(call, { ...boards, media, readLens });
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
  return { tools, dispatch, audit };
}
