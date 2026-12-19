// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { request, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Bridge } from './bridge.js';
import type { Negotiator } from './negotiate.js';
import { nodeVaultFs } from './fs.js';
import { WRITE_HEADER, startReviewServer } from './server.js';
import { defaultStatePath, loadState, saveState } from './state.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holons-notes-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('nodeVaultFs', () => {
  it('lists Markdown notes with mtimes, skipping dot-folders', async () => {
    await mkdir(join(dir, 'Projects'));
    await mkdir(join(dir, '.obsidian'));
    await writeFile(join(dir, 'Inbox.md'), '- #need flour');
    await writeFile(join(dir, 'Projects', 'Roof.md'), '# Roof');
    await writeFile(join(dir, '.obsidian', 'x.md'), 'secret');
    await writeFile(join(dir, 'pic.png'), '');
    const fs = nodeVaultFs(dir);
    const list = await fs.list();
    expect(list.map((f) => f.path).sort()).toEqual(['Inbox.md', 'Projects/Roof.md']);
    expect(list.every((f) => f.mtime > 0)).toBe(true);
    expect(await fs.read('Projects/Roof.md')).toBe('# Roof');
  });

  it('never reads outside the vault', async () => {
    await expect(nodeVaultFs(dir).read('../escape.md')).rejects.toThrow(/outside the vault/);
  });
});

describe('state', () => {
  it('starts fresh with a salt, saves privately and loads back', async () => {
    const path = join(dir, 's', 'state.json');
    const s = await loadState(path);
    expect(s.salt).toMatch(/^[0-9a-f]{64}$/);
    s.dismissed.push('note-x');
    await saveState(path, s);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await loadState(path)).toEqual(s);
  });

  it('refuses a state without a salt rather than minting a new one', async () => {
    const path = join(dir, 'state.json');
    await writeFile(path, JSON.stringify({ lastScan: 5 }));
    await expect(loadState(path)).rejects.toThrow(/no salt/);
  });

  it('keeps the state outside the vault, one per vault', () => {
    const a = defaultStatePath('/v/one', '/home/me');
    expect(a.startsWith('/home/me/.holons-notes/')).toBe(true);
    expect(defaultStatePath('/v/two', '/home/me')).not.toBe(a);
  });
});

describe('review server', () => {
  let server: Server;
  let base: string;
  const calls: string[] = [];
  const bridge: Bridge = {
    scan: async () => (calls.push('scan'), { notes: 0, proposed: 0, dropped: 0 }),
    pending: () => [],
    approve: async (ids) => (calls.push(`approve:${ids.join(',')}`), []),
    dismiss: async (ids) => (calls.push(`dismiss:${ids.join(',')}`), ids.length),
  };
  beforeEach(async () => {
    calls.length = 0;
    server = await startReviewServer({ bridge, port: 0, holonLabel: '<b>me</b>' });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it('serves the page with the label escaped', async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('&#60;b&#62;me&#60;/b&#62;');
    expect(html).not.toContain('<b>me</b>');
  });

  it('refuses a write without the header', async () => {
    const res = await fetch(`${base}/api/approve`, { method: 'POST', body: JSON.stringify({ ids: ['a'] }) });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('refuses a non-loopback Host (DNS rebinding)', async () => {
    // fetch() will not send a forged Host; a raw request does.
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${base}/api/pending`, { headers: { host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it('approves, dismisses and scans with the header', async () => {
    const h = { [WRITE_HEADER]: '1', 'content-type': 'application/json' };
    expect((await fetch(`${base}/api/approve`, { method: 'POST', headers: h, body: JSON.stringify({ ids: ['a', 'b'] }) })).status).toBe(200);
    expect(await (await fetch(`${base}/api/dismiss`, { method: 'POST', headers: h, body: JSON.stringify({ ids: ['c'] }) })).json()).toEqual({ dismissed: 1 });
    expect((await fetch(`${base}/api/scan`, { method: 'POST', headers: h })).status).toBe(200);
    expect(calls).toEqual(['approve:a,b', 'dismiss:c', 'scan']);
  });
});


describe('review server: conversations', () => {
  let server: Server;
  let base: string;
  const sent: unknown[] = [];
  const bridge: Bridge = { scan: async () => ({ notes: 0, proposed: 0, dropped: 0 }), pending: () => [], approve: async () => [], dismiss: async () => 0 };
  const negotiator = {
    me: 'a'.repeat(64),
    start: () => () => {},
    receive: async () => false,
    threads: () => [],
    open: async (holon: string, id: string, move: unknown) => (sent.push(['open', holon, id, move]), { id: 'm1' }),
    send: async (thread: string, move: { type: string }) => {
      if (move.type === 'agree') throw new Error('negotiation: agree is not a move you can make now');
      sent.push(['send', thread, move]);
      return { id: 'm2' };
    },
    discardDraft: async () => true,
    settle: async () => [],
  } as unknown as Negotiator;
  beforeEach(async () => {
    sent.length = 0;
    server = await startReviewServer({ bridge, negotiator, port: 0 });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));
  const h = { [WRITE_HEADER]: '1', 'content-type': 'application/json' };
  const post = (path: string, body: unknown, headers: Record<string, string> = h) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

  it('lists threads with my key and shows the section', async () => {
    expect(await (await fetch(`${base}/api/threads`)).json()).toEqual({ me: 'a'.repeat(64), threads: [] });
    expect(await (await fetch(`${base}/`)).text()).toContain('Conversations');
  });

  it('shows a thread as it is after a send, even with the Send button still focused', async () => {
    const page = await (await fetch(`${base}/`)).text();
    expect(page).toContain('if (r.ok) loadThreads(true);');
    expect(page).toMatch(/if \(!force && [^\n]*a\.value\) return;/);
  });

  it('sends only with the header, numbers as numbers, empty fields left out', async () => {
    expect((await post('/api/threads/send', { thread: 't', type: 'propose', terms: {} }, { 'content-type': 'application/json' })).status).toBe(403);
    expect((await post('/api/threads/send', { thread: 't', type: 'propose', terms: { quantity: '2', unit: 'kg', when: '' }, note: ' hi ' })).status).toBe(200);
    expect(sent).toEqual([['send', 't', { type: 'propose', terms: { quantity: 2, unit: 'kg' }, note: 'hi' }]]);
  });

  it('turns a refused move into a 400 the page can show', async () => {
    const res = await post('/api/threads/send', { thread: 't', type: 'agree' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'agree is not a move you can make now' });
  });

  it('opens only with a question or a proposal', async () => {
    expect((await post('/api/threads/open', { holon: 'h', id: 'o', type: 'agree' })).status).toBe(400);
    expect((await post('/api/threads/open', { holon: ' h ', id: 'o', type: 'inquire', note: 'still free?' })).status).toBe(200);
    expect(sent).toEqual([['open', 'h', 'o', { type: 'inquire', note: 'still free?' }]]);
  });
});
