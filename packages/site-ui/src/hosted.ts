// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Many holons' sites from one deploy: /s/<holon>/… answers a holon's public
// endpoints (./service.ts) for every holon whose ambassadors published a site
// (`settings.site.url`, core `servesSite`), and a 404 for any other. The
// kiosk and the web app mount it, each over the relays it already reads.
//
// The reader is a stranger's (./reader.ts): a throwaway key, enforced reads,
// memory only, never a deploy's own key, which may be seated somewhere and
// could open sealed records onto a public page.
//
// A caller can vary the id or the path to make the deploy read: only a site's
// own paths read (and its scripts never do), a holon found unpublished is
// answered from memory for a minute and one that could not be read for a few
// seconds, ids are held to the shapes surfaces write, and at most `maxSites`
// services stay warm.

import { HOSTED_SITE_PREFIX, readHolonSite, servesSite, type HolonSite } from '@holons/core/site';
import type { HoloSphere } from 'holosphere';
import { createSiteService, SITE_PATHS, SITE_SCRIPTS, type SiteService } from './service.js';

/** Holon ids as surfaces write them: Telegram ids, `holon_…`, H3 cells. */
export const HOSTED_HOLON_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** How long a holon found unpublished is answered from memory. */
const UNPUBLISHED_MS = 60_000;
/** How long a holon whose read failed is answered with a 503 without reading again. */
const FAILED_MS = 5_000;

export interface HostedSitesOptions {
  /** The stranger's instance, made on first use (`createSiteReader`). */
  reader(): HoloSphere;
  /** Bound on each holon's relay catch-up (a serverless function has ~10 s). */
  catchUpMs?: number;
  /** Services kept warm at once (default 200). */
  maxSites?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export interface HostedSites {
  /** The answer for /s/<holon>/…: the site, or a 404 or 503 in plain words. */
  handle(holon: string, req: Request): Promise<Response>;
}

class NotPublished extends Error {}
class ReadFailed extends Error {}

const text = (status: number, body: string, extra: Record<string, string> = {}): Response =>
  new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', ...extra },
  });

const baseOf = (holon: string): string => `${HOSTED_SITE_PREFIX}/${encodeURIComponent(holon)}`;

export function createHostedSites(opts: HostedSitesOptions): HostedSites {
  const max = opts.maxSites ?? 200;
  const now = opts.now ?? Date.now;
  const services = new Map<string, SiteService>();
  /** Holons answered from memory until a time: unpublished (404) or unreadable (503). */
  const held = new Map<string, { until: number; err: Error }>();
  let hs: HoloSphere | null = null;

  const hold = (holon: string, ms: number, err: Error): never => {
    held.set(holon, { until: now() + ms, err });
    if (held.size > max * 10) held.delete(held.keys().next().value as string);
    throw err;
  };

  const read = async (holon: string): Promise<HolonSite> => {
    const h = held.get(holon);
    if (h && now() < h.until) throw h.err;
    hs ??= opts.reader();
    let site: HolonSite;
    try {
      site = await readHolonSite(hs, holon, opts.catchUpMs ? { catchUpMs: opts.catchUpMs } : {});
    } catch (err) {
      return hold(holon, FAILED_MS, new ReadFailed(err instanceof Error ? err.message : String(err)));
    }
    if (!servesSite(site)) return hold(holon, UNPUBLISHED_MS, new NotPublished(holon));
    held.delete(holon);
    return site;
  };

  const serviceOf = (holon: string): SiteService => {
    let s = services.get(holon);
    if (s) {
      services.delete(holon);
    } else {
      s = createSiteService({ read: () => read(holon), base: baseOf(holon), now, log: opts.log });
    }
    services.set(holon, s);
    if (services.size > max) services.delete(services.keys().next().value as string);
    return s;
  };

  return {
    async handle(holon, req) {
      const id = String(holon ?? '').trim();
      if (!HOSTED_HOLON_ID.test(id)) return text(404, 'Not found');
      const path = new URL(req.url).pathname.slice(baseOf(id).length) || '/';
      if (!SITE_PATHS.includes(path)) return text(404, 'Not found');
      const site = serviceOf(id);
      if (SITE_SCRIPTS.includes(path)) return (await site.handle(req)) ?? text(404, 'Not found');
      try {
        await site.site();
      } catch (err) {
        if (err instanceof NotPublished) return text(404, 'This holon has not published a site.', { 'cache-control': 'public, max-age=60' });
        return text(503, 'This page could not be read just now. Try again in a few seconds.', { 'retry-after': '5' });
      }
      return (await site.handle(req)) ?? text(404, 'Not found');
    },
  };
}
