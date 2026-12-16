// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where a holon's site is served, and what a website pastes to show it.
//
// Any Holons web deploy serves a holon's public endpoints under
// `/s/<holon>` (the same paths a meeting place uses), but only for a holon
// whose ambassadors published a site: `settings.site.url` is set. That
// address is their signed word that the holon speaks in public; it may be
// the hosted page itself (`hostedSiteUrl`) or a website of their own that
// embeds it. Every surface shows the same snippet (`siteEmbed`).

import type { SiteIdentity } from './types.js';

/** The path prefix the hosted endpoints live under, before the holon id. */
export const HOSTED_SITE_PREFIX = '/s';

/** Where Holons serves hosted sites when a deploy names no other (`SITE_ORIGIN`). */
export const DEFAULT_SITE_ORIGIN = 'https://hubs.network';

const trimSlash = (s: string): string => s.replace(/\/+$/, '');

/** The origin a server-side surface (the bot, MCP) publishes under: `SITE_ORIGIN`, else `DEFAULT_SITE_ORIGIN`. */
export function siteOrigin(env: { SITE_ORIGIN?: string } = {}): string {
  return trimSlash(env.SITE_ORIGIN?.trim() || DEFAULT_SITE_ORIGIN);
}

/** The base address of a holon's hosted endpoints on a deploy (`origin` like `https://dashboard.holons.io`). */
export function hostedSiteUrl(origin: string, holon: string): string {
  return `${trimSlash(origin)}${HOSTED_SITE_PREFIX}/${encodeURIComponent(String(holon))}`;
}

/** Whether a deploy serves this holon's site: only once its ambassadors published one. */
export function servesSite(identity: Pick<SiteIdentity, 'url'> | null | undefined): boolean {
  return typeof identity?.url === 'string' && identity.url.length > 0;
}

export interface SiteEmbed {
  /** The hosted page. */
  page: string;
  /** What a website pastes: the llms link, the script, and one element per group of sections. */
  snippet: string;
}

/** The addresses and the HTML a website pastes to show a holon served at `base` (see `hostedSiteUrl`). */
export function siteEmbed(base: string): SiteEmbed {
  const page = trimSlash(base);
  const snippet = [
    `<link rel="alternate" type="text/markdown" href="${page}/llms.txt">`,
    `<script src="${page}/holon-site.js"></script>`,
    '',
    '<holon-site show="about,talk"></holon-site>',
    '<holon-site show="programme"></holon-site>',
    '<holon-site show="yields,needs"></holon-site>',
    '<holon-site show="opportunities,partners"></holon-site>',
  ].join('\n');
  return { page, snippet };
}
