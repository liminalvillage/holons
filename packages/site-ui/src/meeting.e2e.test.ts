// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A workshop, as its people's Claudes would go through it: each runs the kit
// in an empty folder, over one real (local) relay and a meeting place. The
// commands are the guide's own.

import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error — the spike relay is plain JS without types
import { startRelay } from '../../holosphere/spike/mini-relay.js';
import { SITE_CATEGORIES, readHolonSite, sitesAt } from '@holons/core/site';
import { guideMd } from './guide.js';
import { runKit } from './kit.js';
import { createMeetingService, wantsGuide } from './meeting.js';
import { nodeHandler } from './node.js';
import { createSiteReader } from './reader.js';

const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

async function workshop() {
  const relay = await startRelay({ maxSubsPerConnection: 20 });
  closers.push(() => relay.close());
  const info = { meeting: 'winter-fair', title: 'Winter Fair', app: 'meeting-e2e', relays: [relay.url ?? `ws://127.0.0.1:${relay.port}`] };
  const reader = createSiteReader({ relays: info.relays, appName: info.app });
  closers.push(() => reader.close());
  let service: ReturnType<typeof createMeetingService>;
  const server: Server = createServer((q, s) => void nodeHandler(service)(q, s));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise((r) => server.close(r)));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  service = createMeetingService({ info, url: at, sites: () => sitesAt(reader, info.meeting), read: (h) => readHolonSite(reader, h), kit: async () => '// kit', ttlMs: 200 });
  const root = await mkdtemp(join(tmpdir(), 'meeting-'));
  closers.push(() => rm(root, { recursive: true, force: true }));

  const person = async (name: string) => {
    const env = { cwd: join(root, name, 'site'), home: join(root, name, 'home') };
    await mkdir(env.cwd, { recursive: true });
    const kit = async (...argv: string[]): Promise<string> => {
      const lines: string[] = [];
      await runKit(argv, { ...env, fetch, say: (l) => void lines.push(l) });
      return lines.join('\n');
    };
    return { ...env, kit, holon: async () => JSON.parse(await readFile(join(env.cwd, 'holon.json'), 'utf8')).holon as string };
  };
  return { at, person };
}

/**
 * A day a week from now: inside the programme (PROGRAMME_DAYS) on any day
 * the tests run. A fixed day of next year fell out of it from January on.
 */
const soon = (): string => new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);

async function until(read: () => Promise<string>, ok: RegExp, ms = 25_000): Promise<string> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read().catch((e) => String(e));
    if (ok.test(v)) return v;
    if (Date.now() > end) throw new Error(`never said ${ok}: ${v}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

describe('a meeting place', () => {
  it('two people who only have its address find each other and agree', { timeout: 120_000 }, async () => {
    const { at, person } = await workshop();
    const ada = await person('ada');
    const bo = await person('bo');

    expect(await ada.kit('start', '--at', `${at}/`, '--name', 'Valle Alta', '--about', 'A mountain farm.', '--color', '#1d4f63')).toContain('is now at Winter Fair');
    await ada.kit('add', 'event', '--title', 'Seed swap', '--when', `${soon()}T15:00`, '--place', 'The kitchen');
    const oil = /id (offer-\w+)/.exec(await ada.kit('add', 'offer', '--title', 'Olive oil', '--category', 'Food', '--quantity', '30', '--unit', 'l'))![1];
    expect(await ada.kit('who')).toBe('Nobody else is here yet.');
    // Commands find the site from the folder it is in, and from inside it.
    for (const cwd of [dirname(ada.cwd), join(ada.cwd, 'pictures')]) {
      await runKit(['who'], { cwd, home: ada.home, fetch, say: (l) => expect(l).toBe('Nobody else is here yet.') });
    }

    await bo.kit('start', '--at', at, '--name', 'Officina Bosco', '--about', 'A wood workshop.');
    const canteen = /id (need-\w+)/.exec(await bo.kit('add', 'need', '--title', 'Oil for the canteen', '--category', 'food', '--quantity', '10', '--unit', 'l'))![1];

    // Ada did nothing: the latecomer is there, and what fits is named.
    await until(() => ada.kit('who'), /"Officina Bosco".*needs 1/i);
    const mine = await until(() => ada.kit('look'), /"Officina Bosco" needs "Oil for the canteen", you offer "Olive oil" \(10 l\)/);
    expect(mine).toContain(`ask ${await bo.holon()} ${canteen} --quantity 10 --from ${oil}`);
    expect(await bo.kit('look', 'valle alta')).toMatch(/Seed swap.*at "The kitchen"/);

    // A question, an answer, a proposal, an agreement: each from a cold start.
    const asked = await ada.kit('ask', 'Officina Bosco', canteen, '--text', 'Do you still need it?');
    const talk = /Talk (\w+)/.exec(asked)![1];
    expect(await ada.kit('talks')).toContain('with "Officina Bosco"');
    expect(await until(() => bo.kit('talks'), /Do you still need it/)).toContain('waiting for YOUR answer');
    await bo.kit('answer', talk, 'inquire', '--text', 'Yes, for January.');
    await until(() => ada.kit('talks'), /Yes, for January/);
    await ada.kit('answer', talk, 'propose', '--quantity', '10', '--from', oil, '--when', 'Saturday');
    await until(() => bo.kit('talks'), /propose \(10 l, when "Saturday"\)/);
    expect(await bo.kit('answer', talk, 'agree')).toContain('agreed');
    await until(() => ada.kit('talks'), /agreed[\s\S]*Written down on your side/);
    await until(() => ada.kit('look'), /"Olive oil": 20 l/);
    expect(await until(() => bo.kit('look'), /Needs: none/)).toContain('Matches with other sites: none');

    // Taking up an offer: the need already listed for it is pointed out until it goes.
    const wish = /id (need-\w+)/.exec(await bo.kit('add', 'need', '--title', 'Oil for wood', '--category', 'food', '--quantity', '5', '--unit', 'l'))![1];
    const second = /Talk (\w+)/.exec(await bo.kit('ask', 'Valle Alta', oil, '--quantity', '5'))![1];
    await until(() => ada.kit('talks'), /propose \(5 l\)/);
    expect(await ada.kit('answer', second, 'agree')).toContain('agreed');
    await until(() => bo.kit('talks'), new RegExp(`still says it needs "Oil for wood" \\[${wish}\\]`));
    await bo.kit('remove', wish);
    expect(await bo.kit('talks')).not.toContain('still says');

    // What their own static pages load, from any origin.
    const base = `${at}/s/${await ada.holon()}`;
    const fragment = await fetch(`${base}/fragment?show=programme,partners`);
    expect(fragment.headers.get('access-control-allow-origin')).toBe('*');
    const html = await fragment.text();
    expect(html).toContain('Seed swap');
    expect(html).toContain('Officina Bosco');
    expect(await (await fetch(`${base}/llms.txt`)).text()).toContain('## Partner: Officina Bosco');
    const wall = await (await fetch(at, { headers: { accept: 'text/html' } })).text();
    expect(wall).toContain('2 sites here');

    // A group chat: one link, on every surface that shows the site.
    await expect(ada.kit('about', '--chat', 'https://t.me/X?start=y')).rejects.toThrow(/invite link/);
    await ada.kit('about', '--chat', 'https://t.me/+AbCd123');
    await until(() => bo.kit('who'), /"Valle Alta".*chat: https:\/\/t\.me\/\+AbCd123/);
    expect(await bo.kit('look', 'Valle Alta')).toContain('chat: https://t.me/+AbCd123');
    await until(async () => (await fetch(at, { headers: { accept: 'text/html' } })).text(), /href="https:\/\/t\.me\/\+AbCd123"/);
    expect(await (await fetch(`${base}/fragment?show=talk`)).text()).toContain('Talk with us on Telegram');
  });

  it('keeps the key out of the folder people upload, and edits only what is there', { timeout: 60_000 }, async () => {
    const { at, person } = await workshop();
    const ada = await person('ada');
    await ada.kit('start', '--at', at, '--name', 'A', '--about', 'B');
    expect(await readdir(ada.cwd)).toEqual(['holon.json']);
    const key = (await readFile(join(ada.home, '.holons-site', await ada.holon(), 'key'), 'utf8')).trim();
    expect(await readFile(join(ada.cwd, 'holon.json'), 'utf8')).not.toContain(key);
    await expect(ada.kit('start', '--at', at, '--name', 'A', '--about', 'B')).rejects.toThrow(/already has a site/);

    const id = /id (event-\w+)/.exec(await ada.kit('add', 'event', '--title', 'Walk', '--when', soon()))![1];
    await ada.kit('change', id, '--title', 'Long walk', '--repeat', 'weekly');
    expect((await until(() => ada.kit('look'), /repeats weekly, "Long walk"/)).match(/Long walk/g)).toHaveLength(1);
    await ada.kit('about', '--url', 'a.example', '--about', 'New words');
    await until(() => ada.kit('look'), /https:\/\/a\.example[\s\S]*New words/);
    await ada.kit('remove', id);
    await until(() => ada.kit('look'), /Events: none/);
    await expect(ada.kit('remove', id)).rejects.toThrow(/nothing with the id/);
    await expect(ada.kit('add', 'event', '--title', 'x', '--when', 'next friday')).rejects.toThrow(/must look like/);

    await ada.kit('leave');
    await until(async () => String((await fetch(`${at}/s/${await ada.holon()}/holon.json`)).status), /404/);
    await expect(ada.kit('look')).rejects.toThrow(/Run join to show it again/);
    await new Promise((r) => setTimeout(r, 1100)); // a later second, so joining is the newest word
    expect(await ada.kit('join')).toContain('Back at Winter Fair');
    await until(() => ada.kit('look'), /^"A"/);
  });

  it('serves only who is there, and tells a Claude from a browser', async () => {
    const { at } = await workshop();
    expect((await fetch(`${at}/s/-1001234567890/holon.json`)).status).toBe(404);
    expect((await fetch(`${at}/guide.md`, { method: 'POST' })).status).toBe(405);
    expect(await (await fetch(at, { headers: { accept: '*/*' } })).text()).toContain(`start --at ${at}`);
    expect(wantsGuide('text/markdown, text/html, */*')).toBe(true);
    expect(wantsGuide('text/html,application/xhtml+xml,*/*;q=0.8')).toBe(false);
    for (const c of SITE_CATEGORIES) expect(guideMd({ title: 't', url: at })).toContain(c);
  });
});
