// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GroupHistories, MAX_MESSAGE_CHARS } from './history.js';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'chat-history-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('GroupHistories', () => {
  it('keeps one window per group, never shared', () => {
    const h = new GroupHistories();
    h.record('a', 'hi a', 'hello a');
    h.record('b', 'hi b', 'hello b');
    expect(h.get('a').map(m => m.content)).toEqual(['hi a', 'hello a']);
    expect(h.get('b').map(m => m.content)).toEqual(['hi b', 'hello b']);
    expect(h.persistent).toBe(false);
  });

  it('is bounded in length and clips long messages', () => {
    const h = new GroupHistories({ maxMessages: 4 });
    for (let i = 0; i < 5; i++) h.record('a', `q${i}`, `r${i}`);
    expect(h.get('a').map(m => m.content)).toEqual(['q3', 'r3', 'q4', 'r4']);
    h.record('b', 'x'.repeat(5000), '');
    expect(h.get('b')[0].content.length).toBe(MAX_MESSAGE_CHARS);
  });

  it('forgets messages after the TTL', () => {
    let now = 1_000_000;
    const h = new GroupHistories({ ttlMs: 1000, now: () => now });
    h.record('a', 'old', 'reply');
    now += 500;
    h.record('a', 'new', 'reply2');
    now += 700;
    expect(h.get('a').map(m => m.content)).toEqual(['new', 'reply2']);
    now += 1000;
    expect(h.get('a')).toEqual([]);
  });

  it('survives a restart through one hashed JSON file per group', () => {
    const dir = tmp();
    const h = new GroupHistories({ dir, namespace: 'signal' });
    h.record('group-1', 'add bread', 'added');
    h.record('group-2', 'other', 'reply');
    const files = readdirSync(dir);
    expect(files).toHaveLength(2);
    for (const f of files) {
      expect(f).toMatch(/^[0-9a-f]{40}\.json$/);
      expect(readFileSync(join(dir, f), 'utf8')).not.toContain('group-');
    }
    const again = new GroupHistories({ dir, namespace: 'signal' });
    expect(again.get('group-1').map(m => m.content)).toEqual([
      'add bread',
      'added',
    ]);
    // Another transport with the same group id sees nothing.
    expect(
      new GroupHistories({ dir, namespace: 'whatsapp' }).get('group-1')
    ).toEqual([]);
  });

  it('clear removes the file', () => {
    const dir = tmp();
    const h = new GroupHistories({ dir });
    h.record('g', 'q', 'r');
    h.clear('g');
    expect(readdirSync(dir)).toEqual([]);
    expect(new GroupHistories({ dir }).get('g')).toEqual([]);
  });

  it('ignores a corrupt file', () => {
    const dir = tmp();
    const errors: unknown[] = [];
    const h = new GroupHistories({ dir, onError: e => errors.push(e) });
    h.record('g', 'q', 'r');
    const f = join(dir, readdirSync(dir)[0]);
    writeFileSync(f, '{not json');
    expect(
      new GroupHistories({ dir, onError: e => errors.push(e) }).get('g')
    ).toEqual([]);
    expect(errors.length).toBe(1);
  });
});
