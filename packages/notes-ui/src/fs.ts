// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A vault on disk as core's `VaultFs` port. Dot-folders (`.obsidian`,
// `.trash`, `.git`) are never walked, and nothing outside the vault root is
// ever read: symlinks are not followed. Writing (status write-back, only when
// asked for) replaces a Markdown note atomically, and only if nobody changed
// it since it was read.

import { readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import type { VaultFs } from '@holons/core/notes';

export interface WritableVaultFs extends VaultFs {
  /** Replace a note's text, unless it no longer reads `expected`; false when it changed meanwhile. */
  write(path: string, text: string, expected: string): Promise<boolean>;
}

export function nodeVaultFs(root: string): WritableVaultFs {
  const base = resolve(root);
  const inside = (path: string): string => {
    const abs = resolve(base, path);
    if (abs !== base && !abs.startsWith(base + sep)) throw new Error(`outside the vault: ${path}`);
    return abs;
  };
  return {
    async list() {
      const out: Array<{ path: string; mtime: number }> = [];
      const walk = async (dir: string): Promise<void> => {
        const entries = await readdir(dir, { withFileTypes: true });
        for (const e of entries) {
          if (e.name.startsWith('.')) continue;
          const abs = join(dir, e.name);
          if (e.isDirectory()) await walk(abs);
          else if (e.isFile() && /\.md$/i.test(e.name)) {
            const s = await stat(abs);
            out.push({ path: relative(base, abs).split(sep).join('/'), mtime: s.mtimeMs });
          }
        }
      };
      await walk(base);
      return out;
    },
    read: async (path) => readFile(inside(path), 'utf8'),
    async write(path, text, expected) {
      if (!/\.md$/i.test(path)) throw new Error(`not a note: ${path}`);
      const abs = inside(path);
      if ((await readFile(abs, 'utf8')) !== expected) return false;
      const { mode } = await stat(abs);
      const tmp = `${abs}.holons-${process.pid}.tmp`;
      await writeFile(tmp, text, { mode: mode & 0o777 });
      await rename(tmp, abs);
      return true;
    },
  };
}
