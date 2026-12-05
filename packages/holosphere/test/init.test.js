// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Start-up: what an instance does before, and when, its store opens.
 *
 *  - A store that cannot open is an error the caller hears — from `ready()`
 *    and from every read and write — not a warning followed by writes that
 *    report success and are kept nowhere.
 *  - A subscription taken before the store has opened still gets what the
 *    store already held (a warm IndexedDB, a file store): the replay waits
 *    for the hydration instead of running over an empty index.
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import HoloSphere from '../holosphere.js';
import { createStore } from '../store/index.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, timeout = 5000, step = 25) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await pred()) return true; await wait(step); }
  return false;
}

describe('init: a store that cannot open', () => {
  let dir;
  let warn;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holo-init-'));
    warn = console.warn;
    console.warn = () => {};
  });
  afterEach(() => {
    console.warn = warn;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('ready() rejects, and reads and writes reject instead of reporting success', async () => {
    const blocker = path.join(dir, 'a-file');
    fs.writeFileSync(blocker, 'not a directory');
    // The store directory sits under a regular file: mkdir fails (ENOTDIR).
    const sphere = new HoloSphere({ appName: 'init-fail', store: { adapter: 'file', dir: path.join(blocker, 'store') } });
    await expect(sphere.ready()).rejects.toThrow(/store did not open/);
    await expect(sphere.put('h', 'notes', { id: 'n1', text: 'x' })).rejects.toThrow(/store did not open/);
    await expect(sphere.get('h', 'notes', 'n1')).rejects.toThrow(/store did not open/);
    await expect(sphere.getAll('h', 'notes')).rejects.toThrow(/store did not open/);
    await sphere.close();
  });

  test('a healthy store still resolves ready()', async () => {
    const sphere = new HoloSphere({ appName: 'init-ok', store: { adapter: 'file', dir } });
    await expect(sphere.ready()).resolves.toBe(sphere);
    await sphere.put('h', 'notes', { id: 'n1', text: 'x' });
    expect((await sphere.get('h', 'notes', 'n1')).text).toBe('x');
    await sphere.close();
  });
});

describe('init: subscribing before the store has opened', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holo-init-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  test('the store replays what it held once it has hydrated', async () => {
    const first = createStore({ appName: 'warm', adapter: 'file', dir });
    await first.open();
    first.putRaw('h', 'notes', 'n1', { id: 'n1', text: 'kept' });
    await first.close();

    const second = createStore({ appName: 'warm', adapter: 'file', dir });
    const seen = [];
    const off = second.watch('h', 'notes', (item, id, meta) => seen.push([id, !!meta.replay]));   // before open()
    await second.open();
    expect(await waitFor(() => seen.length === 1)).toBe(true);
    expect(seen).toEqual([['n1', true]]);
    // Replayed once: a later watcher's replay does not reach the first again.
    second.watch('h', 'notes', () => {});
    await wait(20);
    expect(seen).toHaveLength(1);
    off();
    await second.close();
  });

  test('subscribe() in the same tick as the constructor delivers a warm store\'s records', async () => {
    const first = new HoloSphere({ appName: 'warm-sphere', store: { adapter: 'file', dir } });
    await first.put('h', 'quests', { id: 'q1', title: 'already here' });
    await first.close();

    const second = new HoloSphere({ appName: 'warm-sphere', store: { adapter: 'file', dir } });
    const seen = [];
    const sub = await second.subscribe('h', 'quests', (item) => { if (item) seen.push(item.id); });   // no ready() first
    expect(await waitFor(() => seen.includes('q1'))).toBe(true);
    expect(seen).toEqual(['q1']);
    sub.unsubscribe();
    await second.close();
  });
});
