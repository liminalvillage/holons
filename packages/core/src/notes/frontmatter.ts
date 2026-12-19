// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The YAML frontmatter of a Markdown note, as Obsidian writes it: flat
// `key: value` pairs, inline `[a, b]` lists and `- item` block lists. Nested
// maps and multi-line strings are not read: a key holding one is skipped, never
// misread. No dependency, so core stays light.

import type { Frontmatter, FrontmatterValue } from './types.js';

export interface ParsedNote {
  frontmatter: Frontmatter;
  body: string;
}

type Scalar = string | number | boolean | null;

function scalar(raw: string): Scalar {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.length >= 2 ? s.slice(1, -1) : '';
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function listItems(raw: string): Array<string | number | boolean> {
  return raw
    .split(',')
    .map(scalar)
    .filter((v): v is string | number | boolean => v !== null && v !== '');
}

/** Split a note into its frontmatter and body. A note without one has `{}`. */
export function parseNote(text: string): ParsedNote {
  const src = String(text ?? '').replace(/^﻿/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { frontmatter: {}, body: src };
  return { frontmatter: parseFrontmatter(m[1]), body: src.slice(m[0].length) };
}

/** Read a frontmatter block (without its `---` fences). */
export function parseFrontmatter(block: string): Frontmatter {
  const out: Frontmatter = {};
  const lines = block.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#') || /^\s/.test(line)) continue;
    const kv = /^([A-Za-z0-9_][\w.-]*)\s*:(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const rest = kv[2].trim();
    let value: FrontmatterValue | undefined;
    if (rest.startsWith('[') && rest.endsWith(']')) {
      value = listItems(rest.slice(1, -1));
    } else if (rest === '') {
      // A block list (`- a`), or an empty value. A nested map is skipped.
      const items: Array<string | number | boolean> = [];
      let nested = false;
      while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || lines[i + 1].startsWith('-'))) {
        const next = lines[++i];
        const item = /^\s*-\s+(.*)$/.exec(next);
        if (item) {
          const v = scalar(item[1]);
          if (v !== null && v !== '') items.push(v);
        } else if (next.trim()) {
          nested = true;
        }
      }
      if (nested) continue;
      value = items.length ? items : null;
    } else if (rest === '|' || rest === '>' || /^[|>][+-]?$/.test(rest) || rest.startsWith('{')) {
      while (i + 1 < lines.length && /^\s/.test(lines[i + 1])) i++;
      continue;
    } else {
      value = scalar(rest);
    }
    out[key] = value;
  }
  return out;
}

/** A frontmatter value as a list of strings (`tags: a` and `tags: [a]` alike). */
export function listOf(value: FrontmatterValue | undefined): string[] {
  if (value == null) return [];
  const arr = Array.isArray(value) ? value : [value];
  return arr.map((v) => String(v).trim()).filter(Boolean);
}
