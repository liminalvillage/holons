// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { MAX_PER_GROUP, RecentAttachments } from './recentAttachments.js';

const photo = (id: string) => ({
  id,
  contentType: 'image/jpeg',
  size: 1,
  isVoiceNote: false,
});

describe('RecentAttachments', () => {
  it('finds the quoted message by timestamp and author, per group', () => {
    const r = new RecentAttachments(60_000, () => 0);
    r.remember('g1', 'ada', 100, [photo('a')]);
    expect(r.find('g1', { authorUuid: 'ada', timestamp: 100 })).toEqual([
      photo('a'),
    ]);
    expect(r.find('g1', { authorUuid: 'bo', timestamp: 100 })).toEqual([]);
    expect(r.find('g2', { authorUuid: 'ada', timestamp: 100 })).toEqual([]);
    expect(r.find('g1', { authorUuid: 'ada', timestamp: null })).toEqual([]);
  });

  it('forgets after the TTL, caps per group, and can be switched off', () => {
    let now = 0;
    const r = new RecentAttachments(1000, () => now);
    r.remember('g', 'a', 1, [photo('x')]);
    now = 1001;
    expect(r.find('g', { authorUuid: 'a', timestamp: 1 })).toEqual([]);
    for (let i = 1; i <= MAX_PER_GROUP + 5; i++)
      r.remember('g', 'a', i, [photo(String(i))]);
    expect(r.find('g', { authorUuid: 'a', timestamp: 1 })).toEqual([]);
    expect(
      r.find('g', { authorUuid: 'a', timestamp: MAX_PER_GROUP + 5 })
    ).toHaveLength(1);
    const off = new RecentAttachments(0);
    off.remember('g', 'a', 1, [photo('x')]);
    expect(off.find('g', { authorUuid: 'a', timestamp: 1 })).toEqual([]);
  });
});
