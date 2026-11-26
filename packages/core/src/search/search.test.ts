// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { searchHolon } from './index.js';

const data: Record<string, unknown[]> = {
  quests: [
    { id: 'a', title: 'Roof repair', type: 'task', description: 'tiles leaking' },
    { id: 'b', title: 'Big roof party', type: 'event' },
    { id: 'c', title: 'Sell roof tiles', type: 'offer' },
    { id: 'd', title: 'Gone roof', type: 'task', _deleted: true },
    { id: 'e', title: 'Paint', type: 'task', description: 'Fix the ROOF door' },
  ],
  library: [{ id: 'l1', name: 'Ladder for roof work', type: 'tool' }],
  checklists: [{ id: 'k1', title: 'Opening', items: [{ text: 'check roof' }] }],
};
const reader = {
  getAll: async (_h: string, lens: string) => {
    if (lens === 'notes') throw new Error('no lens');
    return data[lens] ?? [];
  },
};

describe('searchHolon', () => {
  it('finds across lenses, classifies kinds, skips offers and deleted', async () => {
    const hits = await searchHolon(reader, 'h', 'roof');
    expect(hits.map((h) => h.id).sort()).toEqual(['a', 'b', 'e', 'k1', 'l1']);
    expect(hits.find((h) => h.id === 'b')!.kind).toBe('event');
    expect(hits.find((h) => h.id === 'l1')!.kind).toBe('library');
  });

  it('ranks title prefix above body match; all terms required', async () => {
    const hits = await searchHolon(reader, 'h', 'roof', { kinds: ['task'] });
    expect(hits.map((h) => h.id)).toEqual(['a', 'e']);
    expect(hits[1].snippet).toContain('ROOF');
    expect(await searchHolon(reader, 'h', 'roof tiles', { kinds: ['task'] })).toHaveLength(1);
  });

  it('is case-insensitive; empty query yields nothing; limit honoured', async () => {
    expect((await searchHolon(reader, 'h', 'FIX')).map((h) => h.id)).toEqual(['e']);
    expect(await searchHolon(reader, 'h', '  ')).toEqual([]);
    expect(await searchHolon(reader, 'h', 'roof', { limit: 2 })).toHaveLength(2);
  });
});
