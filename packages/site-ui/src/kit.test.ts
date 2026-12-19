// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the kit refuses before it reaches any relay: each mistake a person
// (or their Claude) can make is one line that says what to do instead.

import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KitError, address, runKit } from './kit.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const MEETING = { meeting: 'trial', title: 'Trial', app: 'kit-test', relays: ['ws://127.0.0.1:1'] };

async function folder(opts: { holon?: string; key?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'kit-'));
  dirs.push(root);
  const env = { cwd: join(root, 'site'), home: join(root, 'home') };
  await mkdir(env.cwd, { recursive: true });
  if (opts.holon) await writeFile(join(env.cwd, 'holon.json'), JSON.stringify({ holon: opts.holon, at: 'http://127.0.0.1:1' }));
  if (opts.key !== undefined) {
    await mkdir(join(env.home, '.holons-site', opts.holon!), { recursive: true });
    await writeFile(join(env.home, '.holons-site', opts.holon!, 'key'), opts.key);
  }
  const fetch = vi.fn(async (url: string | URL | Request) => (String(url).endsWith('/meeting.json') ? Response.json(MEETING) : new Response('[]')));
  const kit = (...argv: string[]) => runKit(argv, { ...env, fetch: fetch as unknown as typeof globalThis.fetch, say: () => undefined });
  return { ...env, kit, fetch };
}

describe('the kit refuses, before signing in', () => {
  it('a category or unit that is not one of the shared words', async () => {
    const { kit, fetch } = await folder({ holon: 'h1' });
    await expect(kit('add', 'need', '--title', 'x', '--category', 'materails', '--quantity', '3', '--unit', 'kg')).rejects.toThrow(/"materails" is not one of the shared words \(did you mean materials\?\)/);
    await expect(kit('add', 'offer', '--title', 'x', '--category', 'food', '--unit', 'tonnes')).rejects.toThrow(KitError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a proposal with no terms, and points to the plain reply', async () => {
    const { kit, fetch } = await folder({ holon: 'h1' });
    await expect(kit('answer', 'abcd', 'propose', '--text', 'hi')).rejects.toThrow(/answer <talk> inquire --text/);
    await expect(kit('ask', 'Some site', 'need-1', '--from', 'offer-1', '--text', 'hi')).rejects.toThrow(/--quantity/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a chat link that is a bot link, but takes what people paste', async () => {
    const { kit } = await folder({ holon: 'h1' });
    await expect(kit('about', '--chat', 'https://www.t.me/HolonsBot?start=link_abc')).rejects.toThrow(/invite link/);
    // These pass the chat check and stop only at the missing key.
    for (const pasted of ['t.me/+AbCd123', '@forno_sereno', 't.me/casaselva']) await expect(kit('about', '--chat', pasted)).rejects.toThrow(/not on this computer/);
  });
});

describe('start', () => {
  it('checks --about before it writes a key', async () => {
    const { kit, home } = await folder();
    await expect(kit('start', '--at', 'http://127.0.0.1:1', '--name', 'A', '--about', 'x'.repeat(700))).rejects.toThrow(/--about is at most 600 characters \(yours has 700\)/);
    await expect(stat(join(home, '.holons-site'))).rejects.toThrow();
  });

  it('says when the address is no meeting place', async () => {
    const { cwd, home } = await folder();
    const fetch = vi.fn(async () => new Response('Not found', { status: 404 }));
    await expect(runKit(['start', '--at', 'example.org', '--name', 'A', '--about', 'B'], { cwd, home, fetch: fetch as never, say: () => undefined })).rejects.toThrow(/https:\/\/example\.org is not a holons meeting place/);
  });
});

describe('the key of a site', () => {
  it('missing: says where it was looked for and the two ways on', async () => {
    const { kit } = await folder({ holon: 'h1' });
    await expect(kit('add', 'need', '--title', 'Benches', '--category', 'furniture', '--quantity', '6', '--unit', 'one')).rejects.toThrow(/Copy that folder over[\s\S]*delete holon\.json and run start again/);
  });

  it('damaged: says so, not that it is missing', async () => {
    const { kit } = await folder({ holon: 'h1', key: 'garbage' });
    await expect(kit('add', 'need', '--title', 'Benches', '--category', 'furniture', '--quantity', '6', '--unit', 'one')).rejects.toThrow(/damaged/);
  });
});

describe('address', () => {
  it('adds https, or http for a machine nearby', () => {
    expect(address('forno-sereno.it')).toBe('https://forno-sereno.it');
    expect(address('127.0.0.1:4700')).toBe('http://127.0.0.1:4700');
    expect(address('192.168.1.20:4400/')).toBe('http://192.168.1.20:4400');
    expect(address('localhost:4400')).toBe('http://localhost:4400');
    expect(address('https://x.it/')).toBe('https://x.it');
    expect(address('http://x.it')).toBe('http://x.it');
  });
});
