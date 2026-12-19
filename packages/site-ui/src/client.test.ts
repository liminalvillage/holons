// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import type { HolonSite } from '@holons/core/site';
import { HOLONS_JS } from './client.js';
import { createSiteService, siteTag } from './service.js';

const site = (extra: Partial<HolonSite> = {}): HolonSite => ({
  schema: 1, holon: 'h', name: 'Valle Alta', about: 'A farm.', genes: [], programme: [], needs: [], yields: [], partners: [], opportunities: [], unread: [], read: '2026-12-16T09:00:00.000Z', ...extra,
});

/** Runs holons.js in a page with these scripts; `answers` are what holon.json gives, one per read. */
function load(scripts: Array<{ src: string }>, answers: Array<HolonSite | number>) {
  const fetch = vi.fn(async (_url: URL, _init?: RequestInit) => {
    const next = answers.length > 1 ? answers.shift()! : answers[0];
    return typeof next === 'number' ? new Response('no', { status: next }) : Response.json(next);
  });
  const page = { hidden: false, onVisible: () => {} };
  const document = {
    currentScript: null,
    scripts,
    get hidden() { return page.hidden; },
    addEventListener: (_: string, fn: () => void) => void (page.onVisible = fn),
  };
  const timers: Array<() => void> = [];
  const window: { Holons?: any } = {};
  const warn = vi.fn();
  new Function('document', 'window', 'fetch', 'location', 'console', 'setInterval', 'clearInterval', HOLONS_JS)(
    document, window, fetch, { href: 'http://host.test/page' }, { warn, error: vi.fn() },
    (fn: () => void) => timers.push(fn), (id: number) => void (id && (timers[id - 1] = () => {})),
  );
  const tick = async () => {
    timers.forEach((t) => t());
    await new Promise((r) => setTimeout(r, 0));
  };
  return { Holons: window.Holons, fetch, tick, page, warn };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('holons.js', () => {
  it('reads the site it came from, and calls a subscriber only when something changed', async () => {
    const { Holons, fetch, tick } = load([{ src: 'http://a.test/s/h/holons.js' }], [
      site(), site({ read: '2026-12-16T09:01:00.000Z' }), site({ needs: [{ id: 'n', title: 'Flour', quantity: 5, unit: 'kg' }] }),
    ]);
    const seen: HolonSite[] = [];
    Holons.site().subscribe((s: HolonSite) => seen.push(s));
    await settle();
    expect(String(fetch.mock.calls[0][0])).toBe('http://a.test/s/h/holon.json');
    expect(fetch.mock.calls[0][1]).toEqual({ cache: 'no-cache' });
    await tick(); // only the time of the read differs
    expect(seen).toHaveLength(1);
    await tick();
    expect(seen.map((s) => s.needs.length)).toEqual([0, 1]);
  });

  it('shares one watch per site, gives a late subscriber what it has, and keeps it when a read fails', async () => {
    const { Holons, fetch, tick } = load([], [site(), 503]);
    const one = Holons.site('http://b.test/s/h');
    expect(Holons.site('http://b.test/s/h/')).toBe(one);
    const first = vi.fn();
    one.subscribe(first);
    await settle();
    await tick();
    const late = vi.fn();
    one.subscribe(late);
    expect(late).toHaveBeenCalledWith(expect.objectContaining({ name: 'Valle Alta' }));
    expect(first).toHaveBeenCalledTimes(1);
    await expect(one.get()).resolves.toMatchObject({ name: 'Valle Alta' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('asks for the address when it cannot find its own script, and stops while the tab is hidden', async () => {
    const { Holons, fetch, tick, page } = load([{ src: 'http://host.test/bundle.js' }], [site()]);
    expect(() => Holons.site()).toThrow(/needs the site address/);
    const w = Holons.site('http://c.test/s/h');
    const stop = w.subscribe(() => {});
    await settle();
    page.hidden = true;
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
    page.hidden = false;
    page.onVisible();
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2);
    stop();
    await tick();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('/holon.json and /holons.js', () => {
  it('serves the script, and answers an unchanged site with a 304', async () => {
    let read = site();
    const service = createSiteService({ read: async () => read, ttlMs: 0, base: '/s/h' });
    const js = await service.handle(new Request('http://x.test/s/h/holons.js'));
    expect(js?.headers.get('content-type')).toMatch(/javascript/);
    expect(await js?.text()).toContain('window.Holons');
    const first = await service.handle(new Request('http://x.test/s/h/holon.json'));
    const etag = first!.headers.get('etag')!;
    expect(etag).toBe(siteTag(read));
    read = site({ read: '2026-12-16T10:00:00.000Z' });
    const again = await service.handle(new Request('http://x.test/s/h/holon.json', { headers: { 'if-none-match': etag } }));
    expect(again?.status).toBe(304);
    expect(again?.headers.get('access-control-allow-origin')).toBe('*');
    read = site({ about: 'A bigger farm.' });
    const changed = await service.handle(new Request('http://x.test/s/h/holon.json', { headers: { 'if-none-match': etag } }));
    expect(changed?.status).toBe(200);
    expect(changed?.headers.get('etag')).not.toBe(etag);
  });
});
