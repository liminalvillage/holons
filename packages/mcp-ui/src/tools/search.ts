// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

// Thin MCP wrapper over @holons/core/search.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { searchHolon } from '@holons/core/search';
import type { ToolDeps } from './index.js';

export function registerSearchTools(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    'content_search',
    {
      description:
        "Text search across one holon's tasks, events, library items, checklists and notes. All terms must match; title hits rank first.",
      inputSchema: {
        holon: z.string(),
        query: z.string().min(1),
        kinds: z.array(z.enum(['task', 'event', 'library', 'checklist', 'note'])).optional(),
        limit: z.number().int().positive().optional(),
      },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        const hits = await searchHolon(hs, args.holon, args.query, {
          kinds: args.kinds,
          limit: args.limit ?? 25,
        });
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: true,
                  hits: hits.map(({ record: _r, ...h }) => h),
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: (err as Error).message }],
        };
      }
    },
  );
}
