// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Thin MCP wrapper over @holons/core/appreciation: one member appreciating
// another (the Telegram bot's /appreciate). Reading them back is lens_get_all
// on the `appreciations` lens, so there is no list tool here.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { giveAppreciation, type AppreciationActor } from '@holons/core/appreciation';
import { matchPerson, type PersonLike } from '@holons/core/actions';
import type { ToolDeps } from './index.js';

function ok(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

function fail(message: string, extra?: Record<string, unknown>) {
  return {
    isError: true,
    content: [
      { type: 'text' as const, text: JSON.stringify({ success: false, error: message, ...(extra ?? {}) }, null, 2) },
    ],
  };
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? Object.values(v) : []);

function actorRecord(p: PersonLike): AppreciationActor {
  const out: AppreciationActor = { id: String(p.id) };
  if (p.username) out.username = String(p.username).replace(/^@/, '');
  const first = p.first_name ?? p.firstName;
  if (first) out.first_name = String(first);
  return out;
}

export function registerAppreciationTools(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    'appreciation_create',
    {
      description:
        "Appreciate another member of the holon from the calling member (kudos, not tied to a task). Writes one record to the holon's `appreciations` lens and adds `amount` to the recipient's appreciationReceived and the caller's appreciationGiven on their `users` profiles; the value equation scores it. The recipient must be a member of this holon (by id, @username or name). Appreciating yourself is refused. Read them back with lens_get_all on the `appreciations` lens.",
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        to: z.string().describe('The member to appreciate: their id, @username, or name.'),
        amount: z.number().int().positive().optional().describe('Whole number of appreciation points, default 1.'),
        reason: z.string().optional().describe('What they are appreciated for.'),
      },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        const users = asList(await hs.getAll(args.holon, 'users')).filter(Boolean) as PersonLike[];
        const ref = args.to.trim();
        const exact = users.find((u) => u.id != null && String(u.id) === ref);
        let to: PersonLike | undefined = exact;
        if (!to) {
          const match = matchPerson(ref, users);
          if (!match) return fail(`No member of this holon matches "${ref}".`, { holon: args.holon });
          if ('candidates' in match) {
            return fail(`Several members match "${ref}" — say which.`, {
              candidates: match.candidates.map((c) => ({ id: c.id, name: c.name })),
            });
          }
          to = match.match.person;
        }
        const actor = deps.resolveActor();
        const from: AppreciationActor = { id: String(actor.id) };
        if (actor.username) from.username = actor.username;
        if (actor.first_name) from.first_name = actor.first_name;
        const result = await giveAppreciation(hs, {
          holonId: args.holon,
          from,
          to: actorRecord(to),
          amount: args.amount,
          reason: args.reason,
        });
        if (!result.ok) {
          return fail(result.reason === 'self' ? 'You cannot appreciate yourself.' : 'Invalid appreciation.');
        }
        return ok({ success: true, ...result });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );
}
