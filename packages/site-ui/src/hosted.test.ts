// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from 'vitest';

const reads: string[] = [];
let published = new Set<string>();
let down = false;

vi.mock('@holons/core/site', async () => {
  const real = await vi.importActual<typeof import('@holons/core/site')>('@holons/core/site');
  return {
    ...real,
    readHolonSite: async (_hs: unknown, holon: string) => {
      reads.push(holon);
      if (down) throw new Error('relays down');
      return {
        schema: real.HOLON_SITE_SCHEMA,
        holon,
        name: holon,
        about: '',
        genes: [],
        programme: [],
        needs: [],
        yields: [],
        partners: [],
        opportunities: [],
        unread: [],
        read: new Date(0).toISOString(),
        ...(published.has(holon) ? { url: 'https://example.org' } : {}),
      };
    },
  };
});

const { createHostedSites } = await import('./hosted.js');

const get = (sites: ReturnType<typeof createHostedSites>, holon: string, path = '') =>
  sites.handle(holon, new Request(`https://deploy.example/s/${holon}${path}`));

describe('hosted sites', () => {
  let t = 0;
  let sites: ReturnType<typeof createHostedSites>;
  beforeEach(() => {
    reads.length = 0;
    published = new Set();
    down = false;
    t = 0;
    sites = createHostedSites({ reader: () => ({}) as never, now: () => t });
  });

  it('serves nothing for an id no surface writes, and reads nothing for it', async () => {
    expect((await sites.handle('../etc', new Request('https://deploy.example/s/x'))).status).toBe(404);
    expect((await sites.handle('a'.repeat(81), new Request('https://deploy.example/s/x'))).status).toBe(404);
    expect(reads).toEqual([]);
  });

  it('refuses a holon whose ambassadors published no site, and does not read it again for a minute', async () => {
    expect((await get(sites, '-100111', '/holon.json')).status).toBe(404);
    expect((await get(sites, '-100111')).status).toBe(404);
    expect(reads).toEqual(['-100111']);
    t = 61_000;
    expect((await get(sites, '-100111')).status).toBe(404);
    expect(reads).toEqual(['-100111', '-100111']);
  });

  it('serves a published holon under /s/<holon>', async () => {
    published.add('holon_abc');
    const r = await get(sites, 'holon_abc', '/holon.json');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ name: 'holon_abc', url: 'https://example.org' });
    expect((await get(sites, 'holon_abc', '/holon-site.js')).headers.get('content-type')).toContain('javascript');
    expect((await get(sites, 'holon_abc', '/nope')).status).toBe(404);
  });

  it('reads nothing for a path that is not a site\'s, nor for the scripts', async () => {
    expect((await get(sites, 'holon_abc', '/nope')).status).toBe(404);
    const js = await get(sites, 'holon_abc', '/holon-site.js');
    expect(js.headers.get('content-type')).toContain('javascript');
    expect(reads).toEqual([]);
  });

  it('says to try again when the relays do not answer, and caches nothing', async () => {
    down = true;
    const r = await get(sites, 'holon_abc');
    expect(r.status).toBe(503);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect((await get(sites, 'holon_abc')).status).toBe(503);
    expect(reads).toEqual(['holon_abc']);
    down = false;
    t = 6_000;
    published.add('holon_abc');
    expect((await get(sites, 'holon_abc')).status).toBe(200);
  });
});
