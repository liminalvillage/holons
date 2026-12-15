// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The public endpoints, as a web-standard `Request → Response` so any host
// can mount them: a SvelteKit route, a Netlify function, plain Node.
//
//   /               a whole page
//   /fragment       the sections alone, for <holon-site> (?show=programme,needs&lang=it)
//   /holon-site.js  the <holon-site> element
//   /holon.json     the view model (`@holons/core/site` HolonSite)
//   /llms.txt       the same for language models
//
// One read serves every visitor for `ttlMs`; when the relays do not answer,
// the last good answer keeps the site up.

import { siteLlmsTxt, type HolonSite } from '@holons/core/site';
import { ELEMENT_JS } from './element.js';
import { renderFragment, renderPage, sectionsOf } from './render.js';

export interface SiteServiceOptions {
  read(): Promise<HolonSite>;
  /** How long one read serves everyone (default 20 s). */
  ttlMs?: number;
  /** Where it is mounted, e.g. `/holon` (default: the root). */
  base?: string;
  /** The language of the whole page (a fragment's follows the page it is in). */
  lang?: string;
  now?: () => number;
  log?: (line: string) => void;
}

export interface SiteService {
  /** The site as last read, read again when older than `ttlMs`. */
  site(): Promise<HolonSite>;
  /** The answer to a public request; null when the path is not ours. */
  handle(req: Request): Promise<Response | null>;
}

const CORS = { 'access-control-allow-origin': '*' };

function reply(body: string, type: string, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    headers: { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'public, max-age=20', 'x-content-type-options': 'nosniff', ...CORS, ...extra },
  });
}

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:; base-uri 'none'; form-action 'none'";

export function createSiteService(opts: SiteServiceOptions): SiteService {
  const ttl = opts.ttlMs ?? 20_000;
  const now = opts.now ?? Date.now;
  const base = (opts.base ?? '').replace(/\/+$/, '');
  let last: { site: HolonSite; at: number } | null = null;
  let reading: Promise<HolonSite> | null = null;

  const site = (): Promise<HolonSite> => {
    if (last && now() - last.at < ttl) return Promise.resolve(last.site);
    reading ??= opts
      .read()
      .then((s) => {
        last = { site: s, at: now() };
        return s;
      })
      .catch((err) => {
        opts.log?.(`could not read the holon: ${err instanceof Error ? err.message : String(err)}`);
        if (last) return last.site;
        throw err;
      })
      .finally(() => {
        reading = null;
      });
    return reading;
  };

  const handle = async (req: Request): Promise<Response | null> => {
    const url = new URL(req.url);
    if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return null;
    const path = url.pathname.slice(base.length) || '/';
    if (!['/', '/fragment', '/holon-site.js', '/holon.json', '/llms.txt'].includes(path)) return null;
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    if (path === '/holon-site.js') return reply(ELEMENT_JS, 'text/javascript');
    let s: HolonSite;
    try {
      s = await site();
    } catch {
      return new Response('This page could not be read just now. Try again in a few seconds.', { status: 503, headers: { ...CORS, 'retry-after': '5', 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (path === '/holon.json') return reply(JSON.stringify(s), 'application/json');
    if (path === '/llms.txt') return reply(siteLlmsTxt(s), 'text/markdown');
    if (path === '/fragment') return reply(renderFragment(s, sectionsOf(url.searchParams.get('show')), url.searchParams.get('lang')), 'text/html');
    return reply(renderPage(s, { base, lang: opts.lang }), 'text/html', { 'content-security-policy': PAGE_CSP });
  };

  return { site, handle };
}
