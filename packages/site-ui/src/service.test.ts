// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { HolonSite } from '@holons/core/site';
import { inkOn, renderFragment, renderPage, sectionsOf, whenOf } from './render.js';
import { renderMeeting } from './meeting-page.js';
import { createSiteService } from './service.js';

const site = (extra: Partial<HolonSite> = {}): HolonSite => ({
  schema: 1, holon: 'h', name: 'Valle <b>Alta</b>', about: 'A farm.', genes: [], programme: [], needs: [], yields: [], partners: [], opportunities: [], unread: [], read: '2026-12-15T09:00:00.000Z', ...extra,
});
const evil = '<img src=x onerror=alert(1)>';

describe('render', () => {
  it('escapes every text, partners included', () => {
    const s = site({
      about: evil,
      needs: [{ id: 'n', title: evil, description: evil, quantity: 1, unit: evil }],
      yields: [{ id: 'y', title: evil, quantity: 2, unit: 'kg', mode: 'sell', price: 3, currency: evil }],
      programme: [{ id: 'e', title: evil, location: evil, when: '2026-12-21', start: '2026-12-21T00:00:00.000Z', allDay: true }],
      genes: [{ id: 'g', kind: 'values', title: evil, blurb: evil, cards: [{ title: evil, body: evil }] }],
      partners: [{ holon: 'p', name: evil, url: 'https://p.example/"><script>', programme: [], needs: [], yields: [] }],
      opportunities: [{ id: 'o', direction: 'give', partner: { holon: 'p', name: evil }, need: { id: 'a', title: evil }, yield: { id: 'b', title: evil }, category: evil, quantity: 1, unit: 'one' }],
    });
    for (const html of [renderPage(s), renderFragment(s), renderFragment(s, undefined, 'it'), renderMeeting({ title: evil, url: 'https://m.example', sites: [s], lang: 'it' }), renderPage(s, { lang: 'it' })]) {
      expect(html).not.toContain('<img');
      expect(html).not.toContain('<script');
      expect(html).not.toContain('<b>');
    }
  });

  it('shows only the sections asked for, and no empty one', () => {
    const s = site({ needs: [{ id: 'n', title: 'Flour', quantity: 20, unit: 'kg' }] });
    expect(sectionsOf('needs,nonsense')).toEqual(['needs']);
    expect(sectionsOf('nonsense')).toHaveLength(7);
    expect(sectionsOf('yields,talk,yields')).toEqual(['yields', 'talk']);
    const html = renderFragment(s, sectionsOf('needs,yields'));
    expect(html).toContain('Flour');
    expect(html).not.toContain('What we offer');
  });

  it('says a local time as it was written, and an instant in the holon’s zone', () => {
    const e = (when: string, ends?: string) => ({ id: 'e', title: 't', when, start: new Date(when).toISOString(), ...(ends ? { ends: new Date(ends).toISOString() } : {}), allDay: false });
    expect(whenOf(e('2026-12-21T17:00'), 'Asia/Tokyo')).toContain('17:00');
    expect(whenOf(e('2026-12-21T17:00:00Z'), 'Asia/Tokyo')).toContain('02:00');
    expect(whenOf(e('2026-12-21T17:00', '2026-12-21T19:00'))).toMatch(/17:00 to 19:00$/);
    expect(whenOf(e('2027-01-15T09:00', '2027-01-16T16:00'))).toMatch(/^Fri 15 to Sat 16 January$/);
    expect(renderFragment(site({ needs: [{ id: 'n', title: 'Beds', quantity: 4, unit: 'night' }] }))).toContain('nights');
  });

  it('speaks the language of the page it is in', () => {
    const s = site({
      programme: [{ id: 'e@2027-01-15T20:00', title: 'Cena sociale', when: '2027-01-15T20:00', start: new Date('2027-01-15T20:00').toISOString(), allDay: false, repeats: 'weekly' }],
      yields: [{ id: 'y', title: 'Sala grande', quantity: 2, unit: 'day', mode: 'lend' }],
    });
    const html = renderFragment(s, undefined, 'it-IT');
    for (const said of ['Programma', 'ven 15 gennaio', 'Ogni settimana', 'Cosa offriamo', 'giorni', 'In prestito']) expect(html).toContain(said);
    expect(renderFragment(s, undefined, 'xx')).toContain('Every week');
  });

  it('links the group chat where people may want to talk, and only when there is one', () => {
    const chat = 'https://t.me/+AbCd123';
    const partner = { holon: 'p', name: 'Officina', chat: 'https://t.me/officina_bosco', programme: [], needs: [], yields: [] };
    const opportunity = { id: 'o', direction: 'give' as const, partner, need: { id: 'a', title: 'Oil' }, yield: { id: 'b', title: 'Olive oil' }, category: 'food', quantity: 1, unit: 'one' };
    const s = site({ chat, partners: [partner], opportunities: [opportunity] });
    expect(renderFragment(s, sectionsOf('talk'))).toBe(`<section class="hs-talk"><p><a class="hs-chat" href="${chat}" rel="noopener">Talk with us on Telegram</a></p></section>`);
    expect(renderPage(s)).toContain(`<p class="talk"><a class="hs-chat" href="${chat}"`);
    expect(renderFragment(site(), sectionsOf('talk'))).toBe('');
    expect(renderPage(site())).not.toContain('hs-chat');
    expect(renderFragment(s, sectionsOf('opportunities'))).toContain('· <a class="hs-chat" href="https://t.me/officina_bosco" rel="noopener">talk about this</a>');
    expect(renderFragment(s, sectionsOf('opportunities,partners'), 'it')).toMatch(/parlane con loro[\s\S]*Parla con loro su Telegram/);
    expect(renderMeeting({ title: 'm', url: 'https://m.example', sites: [s], chat: 'https://t.me/+Fair' })).toMatch(/Talk with everyone here on Telegram[\s\S]*Talk with them on Telegram/);
    expect(renderFragment(site({ chat: 'https://chat.example/"><b>' }), sectionsOf('talk'))).not.toContain('<b>');
  });

  it('picks readable ink for any ground', () => {
    expect(inkOn('#1f5f4a')).toBe('#ffffff');
    expect(inkOn('#f2c14e')).toBe('#000000');
  });
});

describe('createSiteService', () => {
  const get = (s: ReturnType<typeof createSiteService>, path: string, method = 'GET') => s.handle(new Request(`https://x.example${path}`, { method }));

  it('answers its own paths under its base and leaves the rest to the host', async () => {
    const s = createSiteService({ read: async () => site(), base: '/holon' });
    expect(await get(s, '/')).toBeNull();
    expect(await get(s, '/holonic')).toBeNull();
    expect(await get(s, '/holon/admin')).toBeNull();
    expect((await get(s, '/holon/holon.json'))!.headers.get('access-control-allow-origin')).toBe('*');
    expect(await (await get(s, '/holon/llms.txt'))!.text()).toContain('# Valle');
    expect((await get(s, '/holon/holon.json', 'POST'))!.status).toBe(405);
  });

  it('reads once for everyone, and stays up on the last answer when the relays go', async () => {
    let reads = 0;
    let t = 0;
    const s = createSiteService({ now: () => t, ttlMs: 10, read: async () => { if (++reads > 1) throw new Error('down'); return site({ about: 'first' }); } });
    await Promise.all([get(s, '/holon.json'), get(s, '/llms.txt'), get(s, '/')]);
    expect(reads).toBe(1);
    t = 100;
    expect(await (await get(s, '/holon.json'))!.json()).toMatchObject({ about: 'first' });
    expect(reads).toBe(2);
    const cold = createSiteService({ read: async () => { throw new Error('down'); } });
    const res = (await get(cold, '/'))!;
    expect([res.status, res.headers.get('cache-control')]).toEqual([503, 'no-store']);
  });
});
