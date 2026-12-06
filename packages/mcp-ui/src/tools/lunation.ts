// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The moon now: a thin wrapper over @holons/core/flows lunarPositionAt (the
// Telegram bot's /lunation, /age, /phase, /newmoon, /fullmoon and /prompt).
// Read-only. `holon` is only used to read settings.timezone for the local
// dates; the instants themselves are the same everywhere.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { lunarDayPrompt, lunarPositionAt } from '@holons/core/flows';
import { readHolonSettings } from '@holons/core/settings';
import type { ToolDeps } from './index.js';

function ok(payload: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text: JSON.stringify({ success: true, ...payload }, null, 2) }] };
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error: message }, null, 2) }],
  };
}

/** A valid IANA zone, or null. */
function zoneOf(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: raw.trim() });
    return raw.trim();
  } catch {
    return null;
  }
}

function local(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));
}

export function registerLunationTools(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    'lunation_now',
    {
      description:
        "Where the moon is in its cycle (read-only, writes nothing). Returns the lunation number (the community's cycle count, a cycle runs new moon to new moon), the day of the lunation (1 = the new moon's day) and age in days, the phase name, this cycle's start and end, the next new moon (opens the next lunation) and next full moon, plus the suggested team activity for the day (the Telegram /prompt table). Times are ISO UTC plus local strings in the holon's settings.timezone.",
      inputSchema: {
        holon: z.string().describe('Holon id (only its settings.timezone is read).'),
        at: z.string().optional().describe('ISO date/time to ask about; default now.'),
      },
    },
    async ({ holon, at }) => {
      try {
        const ts = at ? Date.parse(at) : Date.now();
        if (!Number.isFinite(ts)) return fail(new Error(`"at" is not a date: ${at}`));
        let timeZone = 'UTC';
        try {
          const settings = await readHolonSettings(await deps.getHoloSphere(), holon);
          timeZone = zoneOf((settings as { timezone?: unknown } | null)?.timezone) ?? 'UTC';
        } catch {
          // The moon does not depend on the settings read.
        }
        const p = lunarPositionAt(ts);
        const iso = (ms: number) => new Date(ms).toISOString();
        return ok({
          at: iso(ts),
          timeZone,
          lunation: p.lunation.index,
          day: p.day,
          age: Math.round(p.age * 10) / 10,
          phase: p.phase,
          illuminatedHalf: p.fraction < 0.5 ? 'waxing' : 'waning',
          cycleStart: iso(p.lunation.from),
          cycleEnd: iso(p.lunation.to + 1),
          fullMoon: iso(p.fullMoon),
          nextNewMoon: iso(p.nextNewMoon),
          nextFullMoon: iso(p.nextFullMoon),
          local: {
            cycleStart: local(p.lunation.from, timeZone),
            nextNewMoon: local(p.nextNewMoon, timeZone),
            nextFullMoon: local(p.nextFullMoon, timeZone),
          },
          suggestedActivity: lunarDayPrompt(p.day),
        });
      } catch (err) {
        return fail(err);
      }
    },
  );
}
