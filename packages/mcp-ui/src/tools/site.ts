// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Thin MCP wrappers around @holons/core/site: a holon's website settings
// (`settings.site`: its address, group chat, meeting place, the key that
// answers other sites) and what a website pastes to show it. `settings.site`
// is a guarded field: a save counts only where the MCP key is an ambassador.
// Publishing points the address at the page a Holons deploy serves at
// /s/<holon> (SITE_ORIGIN, default https://hubs.network).

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { readHolonSettings } from '@holons/core/settings';
import { hostedSiteUrl, normalizeSiteSettings, saveSiteSettings, siteEmbed, siteOrigin, type SiteSettings } from '@holons/core/site';
import type { ToolDeps } from './index.js';

function ok(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

function fail(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }] };
}

/** Where a Holons deploy serves this holon's page. */
const hostedFor = (holon: string) => siteEmbed(hostedSiteUrl(siteOrigin(process.env), holon));

export function registerSiteTools(server: McpServer, deps: ToolDeps) {
  server.registerTool(
    'site_settings_get',
    {
      description:
        "A holon's website: `settings.site` (`url` — set means published; `chat` — its group chat; `meeting` — the meeting place it shows itself at; `agent` — the key that answers other sites), and `hosted`: the page a Holons deploy serves for it and the HTML a website pastes to show it (`snippet`).",
      inputSchema: { holon: z.string() },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        const site = normalizeSiteSettings(await readHolonSettings(hs, args.holon));
        return ok({ holon: args.holon, published: !!site.url, site, hosted: hostedFor(args.holon) });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  server.registerTool(
    'site_settings_save',
    {
      description:
        "Change a holon's website (ambassadors only: a guarded settings field). `publish: true` points the address at the hosted page, `publish: false` unpublishes; or give `url` (the organization's own website, https). `chat`: a Telegram invite link or public chat address (a bot's ?start= link is refused). `meeting`: a meeting place name (3–64 lowercase letters, digits, dashes). `''` clears a field; a field left out keeps its value. Show the person what changes before saving.",
      inputSchema: {
        holon: z.string(),
        publish: z.boolean().optional(),
        url: z.string().optional(),
        chat: z.string().optional(),
        meeting: z.string().optional(),
      },
    },
    async (args) => {
      try {
        if (args.publish !== undefined && args.url !== undefined) return fail('Give `publish` or `url`, not both.');
        const patch: SiteSettings = {};
        if (args.publish !== undefined) patch.url = args.publish ? hostedFor(args.holon).page : '';
        if (args.url !== undefined) patch.url = args.url;
        if (args.chat !== undefined) patch.chat = args.chat;
        if (args.meeting !== undefined) patch.meeting = args.meeting;
        if (!Object.keys(patch).length) return fail('Nothing to change.');
        const hs = await deps.getHoloSphere();
        const site = await saveSiteSettings(hs, args.holon, patch, await readHolonSettings(hs, args.holon));
        return ok({ holon: args.holon, published: !!site.url, site });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );
}
