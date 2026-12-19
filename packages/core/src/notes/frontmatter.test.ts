// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { listOf, parseNote } from './frontmatter.js';

describe('parseNote', () => {
  it('splits frontmatter from the body', () => {
    const note = parseNote('---\nholons: need\nqty: 2\nurgent: true\n---\n# Ladder\nFor the roof.\n');
    expect(note.frontmatter).toEqual({ holons: 'need', qty: 2, urgent: true });
    expect(note.body).toBe('# Ladder\nFor the roof.\n');
  });

  it('reads inline and block lists', () => {
    const { frontmatter } = parseNote('---\ntags: [tools, "home"]\naliases:\n  - a\n  - b\n---\n');
    expect(frontmatter.tags).toEqual(['tools', 'home']);
    expect(frontmatter.aliases).toEqual(['a', 'b']);
  });

  it('skips nested maps and multi-line strings rather than misreading them', () => {
    const { frontmatter } = parseNote('---\nmeta:\n  a: 1\nnotes: |\n  long\n  text\ncategory: tools\n---\nbody');
    expect(frontmatter).toEqual({ category: 'tools' });
  });

  it('treats a note without frontmatter as all body', () => {
    expect(parseNote('just text')).toEqual({ frontmatter: {}, body: 'just text' });
  });

  it('listOf reads a scalar and a list alike', () => {
    expect(listOf('a')).toEqual(['a']);
    expect(listOf(['a', 2])).toEqual(['a', '2']);
    expect(listOf(null)).toEqual([]);
  });
});
