// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parseNote } from './frontmatter.js';
import { noteRefOf, extractCandidates, parseInline, scanCandidates } from './extract.js';
import { createMarkdownSource } from './markdown.js';
import type { Note } from './types.js';

const SALT = 'test-salt';

function note(text: string, id = 'Projects/Roof.md', title = 'Ladder'): Note {
  const { frontmatter, body } = parseNote(text);
  return { ref: { source: 'vault', id }, title, body, frontmatter, updatedAt: 1 };
}

describe('parseInline', () => {
  it('reads quantity, unit, tags and fields', () => {
    expect(parseInline(' 2 kg flour #baking [category:: food]')).toEqual({
      title: 'flour',
      quantity: 2,
      unit: 'kg',
      tags: ['baking'],
      fields: { category: 'food' },
    });
  });

  it('keeps a lone number as the title', () => {
    expect(parseInline(' 42').title).toBe('42');
  });

  it('normalises time units', () => {
    const p = parseInline(' 3 hours guitar lessons');
    expect(p).toMatchObject({ quantity: 3, unit: 'hour', title: 'guitar lessons' });
  });
});

describe('extractCandidates', () => {
  it('reads a note declared as one need', () => {
    const [c] = extractCandidates(
      note('---\nholons: need\ncategory: tools\nquantity: 1\nexpires: 2027-01-31\nurgent: true\ntags: [home]\n---\nFor fixing the roof gutter.\n'),
      { salt: SALT },
    );
    expect(c).toMatchObject({
      kind: 'need',
      title: 'Ladder',
      category: 'tools',
      quantity: 1,
      unit: 'one',
      urgency: 'urgent',
      description: 'For fixing the roof gutter.',
      tags: ['home'],
    });
    expect(c.expiresAt).toBe(Date.parse('2027-01-31T23:59:59'));
    expect(c.noteRef).toMatch(/^[0-9a-f]{20}$/);
  });

  it('reads inline needs and offers, skipping ticked ones', () => {
    const cs = extractCandidates(
      note('# Week\n- [ ] #need 2 kg flour [category:: food]\n- [x] #need eggs\n- #offer 3 hours guitar lessons [mode:: give]\n- plain line #need\n'),
      { salt: SALT },
    );
    expect(cs.map((c) => [c.kind, c.title, c.quantity, c.unit])).toEqual([
      ['need', 'flour', 2, 'kg'],
      ['offer', 'guitar lessons', 3, 'hour'],
    ]);
    expect(cs[0]).toMatchObject({ category: 'food', origin: { line: 2 } });
    expect(cs[1].mode).toBe('give');
  });

  it('yields nothing from a private note', () => {
    expect(extractCandidates(note('---\nholons: false\n---\n- #need flour\n'), { salt: SALT })).toEqual([]);
    expect(extractCandidates(note('---\ntags: [private]\nholons: need\n---\n'), { salt: SALT })).toEqual([]);
  });

  it('dedupes the same item declared twice in a note', () => {
    const cs = extractCandidates(note('- #need flour\n- #need  Flour\n'), { salt: SALT });
    expect(cs).toHaveLength(1);
  });

  it('salts note refs and keeps them stable across rescans', () => {
    const item = note('- #need flour\n');
    const a = noteRefOf(SALT, item, 'need', 'flour');
    expect(noteRefOf(SALT, item, 'need', ' Flour ')).toBe(a);
    expect(noteRefOf('other', item, 'need', 'flour')).not.toBe(a);
    expect(noteRefOf(SALT, { ...item, ref: { source: 'vault', id: 'Other.md' } }, 'need', 'flour')).not.toBe(a);
  });
});

describe('createMarkdownSource + scanCandidates', () => {
  const files: Record<string, { text: string; mtime: number }> = {
    'Inbox.md': { text: '- #need a ride to town\n', mtime: 10 },
    'Old.md': { text: '- #offer jam\n', mtime: 1 },
    '.obsidian/workspace.md': { text: '- #need secret\n', mtime: 10 },
    'img.png': { text: '', mtime: 10 },
    'Notes/Bike.md': { text: '---\nholons: offer\nmode: lend\n---\n# Cargo bike\n', mtime: 10 },
  };
  const fs = {
    list: async () => Object.entries(files).map(([path, f]) => ({ path, mtime: f.mtime })),
    read: async (path: string) => files[path].text,
  };

  it('reads Markdown notes, skips dot-folders, titles from heading', async () => {
    const items = await createMarkdownSource(fs).scan();
    expect(items.map((i) => [i.ref.id, i.title])).toEqual([
      ['Inbox.md', 'Inbox'],
      ['Old.md', 'Old'],
      ['Notes/Bike.md', 'Cargo bike'],
    ]);
  });

  it('only rescans notes changed since the last scan', async () => {
    const cs = await scanCandidates(createMarkdownSource(fs), { salt: SALT, since: 5 });
    expect(cs.map((c) => `${c.kind}:${c.title}`)).toEqual(['need:a ride to town', 'offer:Cargo bike']);
  });
});
