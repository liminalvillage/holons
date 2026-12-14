// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A folder of Markdown notes (an Obsidian vault) as a `NoteSource`. The
// file system is a port, so the same source runs over Node's fs in the local
// bridge, over a test fixture here, or over a browser's file access later.

import { parseNote } from './frontmatter.js';
import type { Note, NoteSource } from './types.js';

/** The file access a Markdown source needs. Paths are vault-relative, `/`-separated. */
export interface VaultFs {
  /** Every file in the vault, with its last change in ms since epoch. */
  list(): Promise<Array<{ path: string; mtime: number }>>;
  read(path: string): Promise<string>;
}

export interface MarkdownSourceOptions {
  /** The source's name in note refs. Default `vault`. */
  name?: string;
  /** Leave a path out. Dot-folders (`.obsidian`, `.trash`) are always left out. */
  ignore?: (path: string) => boolean;
}

const isHidden = (path: string): boolean => path.split('/').some((part) => part.startsWith('.'));

function titleOf(path: string, frontmatterTitle: unknown, body: string): string {
  if (typeof frontmatterTitle === 'string' && frontmatterTitle.trim()) return frontmatterTitle.trim();
  const heading = /^#\s+(.+)$/m.exec(body);
  if (heading) return heading[1].trim();
  const file = path.split('/').pop() ?? path;
  return file.replace(/\.md$/i, '');
}

export function createMarkdownSource(fs: VaultFs, options: MarkdownSourceOptions = {}): NoteSource {
  const name = options.name ?? 'vault';
  return {
    name,
    async scan(since?: number): Promise<Note[]> {
      const files = await fs.list();
      const items: Note[] = [];
      for (const f of files) {
        if (!/\.md$/i.test(f.path) || isHidden(f.path)) continue;
        if (options.ignore?.(f.path)) continue;
        if (since != null && !(f.mtime > since)) continue;
        let text: string;
        try {
          text = await fs.read(f.path);
        } catch {
          continue;
        }
        const { frontmatter, body } = parseNote(text);
        items.push({
          ref: { source: name, id: f.path },
          title: titleOf(f.path, frontmatter.title, body),
          body,
          frontmatter,
          updatedAt: f.mtime,
        });
      }
      return items;
    },
  };
}
