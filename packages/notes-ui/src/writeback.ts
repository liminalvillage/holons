// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Status write-back, when the person asks for it (`--write-back`): for each
// record published from a vault note, read what became of it and write that
// into the note — on its declaring line, in the frontmatter of a whole-note
// declaration, or in the frontmatter list of a note's AI suggestions. A note
// is written only when a status changed, and only if nobody edited it since
// it was read. Notes of other sources (the holon profile) are left alone.

import {
  createMarkdownSource,
  extractCandidates,
  isFinished,
  noteRecordId,
  setFrontmatterStatus,
  setLineStatus,
  statusOfRecord,
} from '@holons/core/notes';
import type { Quest } from '@holons/core/tasks';
import type { WritableVaultFs } from './fs.js';
import type { BridgeState } from './state.js';

export interface WriteBackOptions {
  fs: WritableVaultFs;
  /** The vault source's name in origins (`vault`). */
  source?: string;
  state: BridgeState;
  save(state: BridgeState): Promise<void>;
  /** The record as published now, from the person's holon. */
  read(recordId: string): Promise<Quest | null>;
  log?: (line: string) => void;
}

export interface WriteBackReport {
  /** Notes rewritten. */
  written: number;
  /** Notes skipped because they changed while being updated (tried again next time). */
  busy: number;
}

export function createWriteBack(opts: WriteBackOptions) {
  const prefix = `${opts.source ?? 'vault'}:`;
  const log = opts.log ?? (() => {});

  return async function run(): Promise<WriteBackReport> {
    const { state } = opts;
    // What each record's status is now, grouped by the note it came from.
    const byNote = new Map<string, Array<{ id: string; status: string }>>();
    for (const [id, entry] of Object.entries(state.published)) {
      if (!entry.origin.startsWith(prefix)) continue;
      const status = statusOfRecord(await opts.read(id));
      byNote.set(entry.origin, [...(byNote.get(entry.origin) ?? []), { id, status }]);
    }

    let written = 0;
    let busy = 0;
    let updated = false;
    for (const [origin, items] of byNote) {
      if (items.every((i) => state.published[i.id].status === i.status)) continue;
      const path = origin.slice(prefix.length);
      let before: string;
      try {
        before = await opts.fs.read(path);
      } catch {
        continue; // The note is gone: nothing to write into.
      }
      // The note exactly as the bridge read it, so line numbers and titles agree.
      const [note] = await createMarkdownSource({ list: async () => [{ path, mtime: 0 }], read: async () => before }, { name: prefix.slice(0, -1) }).scan();
      if (!note) continue;
      const declared = new Map(extractCandidates(note, { salt: state.salt }).map((c) => [noteRecordId(c), c]));

      let text = before;
      const suggested: string[] = [];
      for (const { id, status } of items) {
        const entry = state.published[id];
        const c = declared.get(id);
        if (c?.origin.line) text = setLineStatus(text, c.origin.line, status, isFinished(status));
        else if (c) text = setFrontmatterStatus(text, status);
        else if (entry.suggested) suggested.push(`${entry.title}: ${status}`);
      }
      if (suggested.length) text = setFrontmatterStatus(text, suggested);

      if (text !== before && !(await opts.fs.write(path, text, before))) {
        busy++;
        continue;
      }
      if (text !== before) {
        written++;
        log(`wrote status into ${path}`);
      }
      for (const { id, status } of items) state.published[id].status = status;
      updated = true;
    }
    if (updated) await opts.save(state);
    return { written, busy };
  };
}
