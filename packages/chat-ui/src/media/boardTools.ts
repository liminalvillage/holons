// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Board tools — chat UI tools (answered locally, like attach_picture) that
 * render the group holon's task board, calendar or roles as one image. The
 * data is read through the sandbox's own scoped `lens_get_all` call, pinned
 * to the bound holon server-side: the model cannot name a holon, so a board
 * can only ever show this group's holon.
 */
import {
  calendarBoard,
  rolesBoard,
  taskBoard,
  type BoardClock,
} from '@holons/core/sandbox';
import type { AgentTool, ToolCall, ToolResult } from '@holons/ai-ui';
import {
  calendarSvg,
  rolesSvg,
  svgToPng,
  taskBoardSvg,
} from '../render/boards.js';
import type { TurnMedia } from './turnMedia.js';

export const SEND_TASK_BOARD = 'send_task_board';
export const SEND_CALENDAR = 'send_calendar';
export const SEND_ROLES = 'send_roles';

export const BOARD_TOOLS: AgentTool[] = [
  {
    name: SEND_TASK_BOARD,
    description:
      "Send an image of this group's task wall: open tasks (title, who is on it, status) and the events still to come, today's included — the same wall the kiosk shows. Use when someone asks to see the tasks / the to-do list / the board.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: SEND_CALENDAR,
    description:
      "Send an image of this group's events and dated tasks from today on (an event that already started today included). Use when someone asks for the events, what is coming up, the calendar or the agenda.",
    inputSchema: {
      type: 'object',
      properties: {
        days: {
          type: 'number',
          description: 'How many days ahead (1-60, default 14).',
        },
      },
    },
  },
  {
    name: SEND_ROLES,
    description: "Send an image of this group's roles and who holds each one.",
    inputSchema: { type: 'object', properties: {} },
  },
];

/** The boards need this tool: they are drawn from the holon's lenses. */
export const LENS_READER = 'lens_get_all';

/** The board tools a source can serve: none when it cannot read lenses. */
export function boardToolsFor(tools: readonly { name: string }[]): AgentTool[] {
  const names = new Set(tools.map(t => t.name));
  return names.has(LENS_READER)
    ? BOARD_TOOLS.filter(t => !names.has(t.name))
    : [];
}

export function isBoardTool(name: string): boolean {
  return (
    name === SEND_TASK_BOARD || name === SEND_CALENDAR || name === SEND_ROLES
  );
}

export interface BoardContext {
  /** Read a lens of the bound holon through the scoped tool path. */
  readLens(lens: string): Promise<unknown[]>;
  media: TurnMedia;
  holonName: string;
  /** The group's IANA timezone: boards read stored times on its clock. */
  timeZone?: string;
  /** The current instant (tests pin it). */
  now?: () => Date;
  render?: (svg: string) => Promise<Uint8Array>;
  /** The holon's language for the board's words (read from its settings). */
  language?: () => Promise<string>;
  /** Image theme (default dark). */
  theme?: 'dark' | 'light';
}

function clockOf(ctx: BoardContext): BoardClock {
  return {
    now: ctx.now?.() ?? new Date(),
    ...(ctx.timeZone ? { timeZone: ctx.timeZone } : {}),
  };
}

/** What the model is told about a board it sent. */
function boardResult(summary: string): string {
  return `Image attached to your reply (${summary}). Do not repeat the list in the text; one short line is enough.`;
}

/** The summary inside a board's result, for a reply no model words. */
export function boardSummary(content: string): string | null {
  return (
    /^Image attached to your reply \((.+?)\)\. /.exec(content)?.[1] ?? null
  );
}

/** Answer a board tool call: read, select (core), draw, attach. */
export async function runBoardTool(
  call: ToolCall,
  ctx: BoardContext
): Promise<ToolResult> {
  const render = ctx.render ?? svgToPng;
  try {
    const opts = {
      language: (await ctx.language?.().catch(() => 'en')) ?? 'en',
      theme: ctx.theme ?? 'dark',
    };
    let svg: string;
    let summary: string;
    if (call.name === SEND_TASK_BOARD) {
      const board = taskBoard(await ctx.readLens('quests'), clockOf(ctx));
      svg = taskBoardSvg(ctx.holonName, board, opts);
      summary = `${board.rows.length + board.more} open task(s)`;
    } else if (call.name === SEND_CALENDAR) {
      const raw = Number(call.input.days);
      const days = Number.isFinite(raw)
        ? Math.min(60, Math.max(1, Math.round(raw)))
        : 14;
      const board = calendarBoard(
        await ctx.readLens('quests'),
        clockOf(ctx),
        days
      );
      svg = calendarSvg(ctx.holonName, days, board, opts);
      summary = `${board.rows.length + board.more} item(s) in the next ${days} days`;
    } else if (call.name === SEND_ROLES) {
      const board = rolesBoard(await ctx.readLens('roles'));
      svg = rolesSvg(ctx.holonName, board, opts);
      summary = `${board.rows.length + board.more} role(s)`;
    } else {
      return {
        id: call.id,
        content: `refused: unknown board ${call.name}`,
        isError: true,
      };
    }
    const png = await render(svg);
    if (!ctx.media.addRendered(png, 'image/png'))
      return {
        id: call.id,
        content: 'refused: too many images in one reply',
        isError: true,
      };
    return {
      id: call.id,
      content: boardResult(summary),
      isError: false,
    };
  } catch (err) {
    return {
      id: call.id,
      content: `error: could not draw the board (${String(err)})`,
      isError: true,
    };
  }
}
