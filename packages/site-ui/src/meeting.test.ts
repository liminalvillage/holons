// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { HolonSite, SiteIdentity } from '@holons/core/site';
import { createMeetingService } from './meeting.js';

const view = (holon: string, name: string): HolonSite => ({
  schema: 1, holon, name, about: `${name} says hi`, genes: [], programme: [], needs: [], yields: [], partners: [], opportunities: [], unread: [], read: '2026-12-15T09:00:00.000Z',
});

describe('a meeting place host', () => {
  it('hides a site everywhere it serves, and shows it again when the list changes', async () => {
    const here: SiteIdentity[] = [{ holon: 'a', name: 'Valle Alta' }, { holon: 'spam', name: 'BUY NOW' }];
    let hidden = ['spam'];
    let t = 0;
    const m = createMeetingService({
      info: { meeting: 'fair', title: 'Fair', app: 'x', relays: [] },
      url: 'https://m.example',
      sites: async () => here,
      hidden: async () => hidden,
      read: async (h) => view(h, here.find((s) => s.holon === h)!.name),
      kit: async () => '',
      now: () => t,
    });
    const get = (path: string, accept = 'application/json') => m.handle(new Request(`https://m.example${path}`, { headers: { accept } }));
    expect((await (await get('/sites.json')).json()).map((s: SiteIdentity) => s.holon)).toEqual(['a']);
    expect(await (await get('/', 'text/html')).text()).not.toContain('BUY NOW');
    expect((await get('/s/spam/holon.json')).status).toBe(404);
    expect((await get('/s/a/holon.json')).status).toBe(200);
    hidden = [];
    t = 60_000;
    expect((await (await get('/sites.json')).json()).map((s: SiteIdentity) => s.holon)).toEqual(['a', 'spam']);
  });

  it('leaves a hidden site out of the partners and matches of every other site', async () => {
    const spam = { holon: 'spam', name: 'SPAM CASINO', url: 'https://spam.example', chat: 'https://t.me/+Spam1' };
    const good: HolonSite = {
      ...view('good', 'Good'),
      partners: [{ ...spam, programme: [], needs: [], yields: [] }],
      opportunities: [{ id: 'o1', direction: 'give', partner: spam, need: { id: 'n', title: 'Chips' }, yield: { id: 'y', title: 'Wood' }, category: 'materials', quantity: 1 } as HolonSite['opportunities'][number]],
      unread: ['spam'],
    };
    const m = createMeetingService({
      info: { meeting: 'fair', title: 'Fair', app: 'x', relays: [] },
      url: 'https://m.example',
      sites: async () => [{ holon: 'good', name: 'Good' }, spam],
      hidden: () => ['spam'],
      read: async () => good,
      kit: async () => '',
    });
    const get = async (path: string) => (await m.handle(new Request(`https://m.example${path}`))).text();
    for (const path of ['/s/good/fragment', '/s/good/holon.json', '/s/good/llms.txt', '/s/good/']) {
      const body = await get(path);
      expect(body, path).not.toMatch(/SPAM|spam\.example|Spam1/);
    }
    expect(JSON.parse(await get('/s/good/holon.json'))).toMatchObject({ partners: [], opportunities: [], unread: [] });
  });

  it('tells every Claude about its own group chat', async () => {
    const m = createMeetingService({ info: { meeting: 'fair', title: 'Fair', app: 'x', relays: [], chat: 'https://t.me/+Fair1' }, url: 'https://m.example', sites: async () => [], read: async () => view('a', 'A'), kit: async () => '' });
    expect(await (await m.handle(new Request('https://m.example/guide.md'))).text()).toContain('one group chat: https://t.me/+Fair1');
  });
});
