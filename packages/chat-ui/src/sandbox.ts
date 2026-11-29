// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The sandbox between the agent and the tools. For one group, one sender:
 * the agent is shown only the tools `@holons/core/sandbox` admits (holon
 * fields hidden), and every call it makes is re-checked and pinned to the
 * group's holon server-side before it reaches a tool — whatever the model
 * asks for, it cannot touch another holon.
 *
 * With a `TurnMedia`, the chat UI tools (attach a picture, send a QR code)
 * are offered too and answered locally, and every successful tool result is
 * read for record pictures — the only pictures the reply may then carry.
 */
import {
  sandboxTools,
  scopeToolCall,
  type SandboxTool,
} from '@holons/core/sandbox';
import type {
  AgentTool,
  ToolAudit,
  ToolCall,
  ToolDispatcher,
  ToolResult,
} from '@holons/ai-ui';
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

export function createSandboxSession(input: {
  source: ToolSource;
  holonId: string;
  actor: SandboxActor;
  /** This turn's pictures; enables the chat UI tools. */
  media?: TurnMedia;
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
    const scoped = scopeToolCall(byName.get(call.name), call.input, holonId, {
      isAdmin: actor.isAdmin,
    });
    if (!scoped.ok) {
      audit.push({ name: call.name, ok: false });
      input.onToolCall?.(call.name, 'refused');
      return {
        id: call.id,
        content: `refused: ${scoped.error}`,
        isError: true,
      };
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
  }
  return { tools, dispatch, audit };
}
