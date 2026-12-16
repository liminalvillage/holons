// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A meeting place on the web: the one address people give their Claude.
//
//   /              for people, who is here; for a Claude (or curl), the guide
//   /guide.md      how to help someone join
//   /kit.mjs       the program the guide uses
//   /meeting.json  the place's name, namespace and relays
//   /sites.json    who is here
//   /s/<holon>/…   each site's public endpoints (service.ts), so a static
//                  page on any host can show its holon
//
// It holds no key and writes nothing. Which sites are here is core's answer
// (`sitesAt`); only those are served, so it is no window on other holons.
// Its host can hide a site (`hidden`): it is then gone from the page, from
// /sites.json, from /s/<holon>, and from every other site's partners and
// matches served here; nothing is written anywhere.

import { meetingName, upNext, type HolonSite, type SiteIdentity } from '@holons/core/site';
import { guideMd } from './guide.js';
import type { MeetingInfo, MeetingSite } from './kit.js';
import { renderMeeting } from './meeting-page.js';
import { createSiteService, type SiteService } from './service.js';

export interface MeetingServiceOptions {
  info: MeetingInfo;
  /** Its public address. */
  url: string;
  /** Who is here (core `sitesAt`). */
  sites(): Promise<SiteIdentity[]>;
  /** Sites the host does not show, asked again on every look at who is here. */
  hidden?(): Iterable<string> | Promise<Iterable<string>>;
  /** One site's public view (core `readHolonSite`). */
  read(holon: string): Promise<HolonSite>;
  /** The language of its pages: English (default) or Italian. */
  lang?: string;
  /** The kit's source. */
  kit(): Promise<string>;
  /** How long one answer serves everyone (default 5 s). */
  ttlMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

/** How soon after a look at who is here a name not found is looked for again. */
const RETRY_MS = 1000;

/** Markdown for whoever asks for it or does not ask for a web page: Claude, curl. */
export function wantsGuide(accept: string | null): boolean {
  const a = (accept ?? '').toLowerCase();
  return a.includes('text/markdown') || !a.includes('text/html');
}

export function createMeetingService(opts: MeetingServiceOptions): { handle(req: Request): Promise<Response> } {
  const ttl = opts.ttlMs ?? 5000;
  const now = opts.now ?? Date.now;
  const url = opts.url.replace(/\/+$/, '');
  if (!meetingName(opts.info.meeting)) throw new Error('A meeting place is named with 3 to 64 lowercase letters, digits and dashes.');
  const services = new Map<string, SiteService>();
  let last: { sites: SiteIdentity[]; at: number } | null = null;
  let looking: Promise<SiteIdentity[]> | null = null;
  let off = new Set<string>();

  const sites = (maxAge = ttl): Promise<SiteIdentity[]> => {
    if (last && now() - last.at < maxAge) return Promise.resolve(last.sites);
    looking ??= Promise.all([opts.sites(), opts.hidden?.() ?? []])
      .then(([all, hide]) => {
        off = new Set(hide);
        const s = all.filter((x) => !off.has(x.holon));
        last = { sites: s, at: now() };
        for (const id of services.keys()) if (!s.some((x) => x.holon === id)) services.delete(id);
        return s;
      })
      .catch((err) => {
        opts.log?.(`could not see who is here: ${err instanceof Error ? err.message : String(err)}`);
        if (last) return last.sites;
        throw err;
      })
      .finally(() => {
        looking = null;
      });
    return looking;
  };

  /** A site's view without the sites the host hides, as partners or as matches. */
  const unhidden = (view: HolonSite): HolonSite =>
    off.size ? { ...view, partners: view.partners.filter((p) => !off.has(p.holon)), opportunities: view.opportunities.filter((o) => !off.has(o.partner.holon)), unread: view.unread.filter((h) => !off.has(h)) } : view;

  const serviceOf = (holon: string): SiteService => {
    let s = services.get(holon);
    if (!s) {
      s = createSiteService({ base: `/s/${holon}`, lang: opts.lang, read: () => opts.read(holon).then(unhidden), ttlMs: ttl, now, log: opts.log });
      services.set(holon, s);
    }
    return s;
  };

  /** Everyone's public view; a site that cannot be read just now is left out of the page, not of the list. */
  const views = async (): Promise<Array<{ site: SiteIdentity; view: HolonSite | null }>> => {
    const here = await sites();
    return Promise.all(here.map(async (site) => ({ site, view: await serviceOf(site.holon).site().catch(() => null) })));
  };

  const reply = (body: string, type: string, extra: Record<string, string> = {}) =>
    new Response(body, { headers: { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*', ...extra } });

  const handle = async (req: Request): Promise<Response> => {
    const { pathname } = new URL(req.url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    try {
      if (pathname === '/guide.md' || (pathname === '/' && wantsGuide(req.headers.get('accept')))) return reply(guideMd({ title: opts.info.title, url, chat: opts.info.chat }), 'text/markdown', { vary: 'accept' });
      if (pathname === '/kit.mjs') return reply(await opts.kit(), 'text/javascript');
      if (pathname === '/meeting.json') return reply(JSON.stringify(opts.info), 'application/json');
      if (pathname === '/sites.json') {
        const rows = (await views()).map(({ site, view }): MeetingSite => ({ ...site, about: view?.about ?? '', programme: view ? upNext(view.programme).length : 0, needs: view?.needs.length ?? 0, yields: view?.yields.length ?? 0 }));
        return reply(JSON.stringify(rows), 'application/json');
      }
      if (pathname === '/') {
        const seen = (await views()).flatMap(({ view }) => (view ? [view] : []));
        return reply(renderMeeting({ title: opts.info.title, url, sites: seen, lang: opts.lang, chat: opts.info.chat }), 'text/html', {
          vary: 'accept',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:; base-uri 'none'; form-action 'none'",
        });
      }
      const holon = /^\/s\/([^/]+)/.exec(pathname)?.[1];
      if (holon) {
        const id = decodeURIComponent(holon);
        const isHere = (list: SiteIdentity[]) => list.some((s) => s.holon === id);
        if (isHere(await sites()) || isHere(await sites(RETRY_MS))) {
          const answer = await serviceOf(id).handle(req);
          if (answer) return answer;
        } else return new Response('No site with this id is at this meeting place.', { status: 404, headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' } });
      }
      return new Response('Not found', { status: 404 });
    } catch (err) {
      opts.log?.(`${pathname}: ${err instanceof Error ? err.message : String(err)}`);
      return new Response('The relays did not answer just now. Try again in a few seconds.', { status: 503, headers: { 'retry-after': '5', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
    }
  };
  return { handle };
}
