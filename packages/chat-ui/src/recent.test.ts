// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { MAX_RECENT_CHARS, RecentChatter } from './recent.js';

describe('RecentChatter', () => {
  it('keeps a small window per group, oldest first, never mixing groups', () => {
    const now = { t: 0 };
    const r = new RecentChatter({ maxMessages: 2, now: () => now.t });
    r.record('g1', 'one', 'Ada');
    r.record('g1', 'two');
    r.record('g1', 'three', 'Bo');
    r.record('g2', 'elsewhere');
    expect(r.get('g1').map(m => m.text)).toEqual(['two', 'three']);
    expect(r.get('g1')[1].from).toBe('Bo');
    expect(r.get('g2').map(m => m.text)).toEqual(['elsewhere']);
  });

  it('forgets after the TTL, ignores empty text, clips long text', () => {
    const now = { t: 0 };
    const r = new RecentChatter({ ttlMs: 1000, now: () => now.t });
    r.record('g1', '   ');
    r.record('g1', 'x'.repeat(MAX_RECENT_CHARS + 50));
    expect(r.get('g1')[0].text).toHaveLength(MAX_RECENT_CHARS);
    now.t = 1000;
    expect(r.get('g1')).toEqual([]);
  });

  it('clears a group', () => {
    const r = new RecentChatter();
    r.record('g1', 'hi');
    r.clear('g1');
    expect(r.get('g1')).toEqual([]);
  });
});
