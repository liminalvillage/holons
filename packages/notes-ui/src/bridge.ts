// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The bridge loop, without a disk, a relay or a server: scan the notes that
// changed, propose what they declare (core's staging), keep the proposals
// until the person approves or turns them down, and publish only the
// approved ones, through core's `applyChangeset`.

import { applyChangeset, type ApplyOutcome, type StagedChange } from '@holons/core/actions';
import { createHash } from 'node:crypto';
import { STATUS_FIELD, extractCandidates, noteRecordId, stageCandidates, type Note, type NoteCandidate, type NoteSource, type RecordContext } from '@holons/core/notes';
import type { Quest } from '@holons/core/tasks';
import type { BridgeState } from './state.js';

export interface BridgePorts {
  /** Ids of the note records already in the person's holon. */
  existingIds(): Promise<Set<string>>;
  /** Write and publish one approved record. */
  publish(holon: string, record: Quest): Promise<boolean>;
  /** The holon's map cell, when it has one. */
  hex?(): Promise<string | null | undefined>;
}

export interface BridgeOptions {
  source: NoteSource;
  state: BridgeState;
  save(state: BridgeState): Promise<void>;
  ports: BridgePorts;
  /** Whose holon, as whom, and what the policy lets out. */
  record: Omit<RecordContext, 'hex' | 'now'>;
  /** A model's suggestions for a note that opts in (core's `suggestCandidates`); none when absent. */
  suggest?: (note: Note, declared: NoteCandidate[]) => Promise<NoteCandidate[]>;
  log?: (line: string) => void;
  now?: () => number;
}

/** Where a note lives, as state keys name it. */
export const originKey = (note: Pick<Note, 'ref'>): string => `${note.ref.source}:${note.ref.id}`;

/** The note's text as a model reads it: written-back statuses and ticks do not count as a change. */
const textHash = (note: Note): string =>
  createHash('sha256')
    .update(note.title + '\u0000' + note.body.replace(new RegExp(`\\s*\\[${STATUS_FIELD}::[^\\]]*\\]`, 'g'), '').replace(/^(\s*[-*+]\s+)\[[xX]\]/gm, '$1[ ]'))
    .digest('hex');

export interface ScanReport {
  /** Notes read this time. */
  notes: number;
  /** Proposals added or refreshed. */
  proposed: number;
  /** Proposals dropped because their note no longer declares them. */
  dropped: number;
  /** Notes a model could not read this time (they are read again when they change). */
  suggestFailed?: number;
}

export interface Bridge {
  scan(): Promise<ScanReport>;
  pending(): StagedChange[];
  approve(ids: readonly string[]): Promise<ApplyOutcome[]>;
  dismiss(ids: readonly string[]): Promise<number>;
}

export function createBridge(opts: BridgeOptions): Bridge {
  const { source, state, ports } = opts;
  const now = opts.now ?? Date.now;
  let running: Promise<unknown> = Promise.resolve();
  // One operation at a time: a scan and an approval never interleave.
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = running.then(fn, fn);
    running = next.catch(() => undefined);
    return next;
  };

  let suggestFailed = 0;
  /** A model's suggestions, read once per text of the note. */
  const suggestionsFor = async (item: Note, declared: NoteCandidate[]): Promise<NoteCandidate[]> => {
    if (!opts.suggest) return [];
    const key = originKey(item);
    const hash = textHash(item);
    const cached = state.suggestions[key];
    if (cached?.hash === hash) return cached.candidates;
    try {
      const candidates = await opts.suggest(item, declared);
      state.suggestions[key] = { hash, candidates };
      return candidates;
    } catch (err) {
      suggestFailed++;
      opts.log?.(`could not read "${item.title}" with the model: ${err instanceof Error ? err.message : String(err)}`);
      return cached?.candidates ?? [];
    }
  };

  const scan = () =>
    serial(async (): Promise<ScanReport> => {
      const startedAt = now();
      suggestFailed = 0;
      const items = await source.scan(state.lastScan || undefined);
      if (!items.length) {
        state.lastScan = startedAt;
        await opts.save(state);
        return { notes: 0, proposed: 0, dropped: 0 };
      }
      const [existing, hex] = await Promise.all([ports.existingIds(), ports.hex?.() ?? Promise.resolve(undefined)]);
      const dismissed = new Set(state.dismissed);
      const changed = new Set(items.map(originKey));

      // What a changed note no longer declares goes; what it declares is restaged.
      const fromChanged = state.pending.changes.filter((c) => changed.has(state.origins[c.id] ?? '')).map((c) => c.id);
      let changes = state.pending.changes.filter((c) => !changed.has(state.origins[c.id] ?? ''));
      const origins: Record<string, string> = {};
      for (const c of changes) origins[c.id] = state.origins[c.id];

      let proposed = 0;
      for (const item of items) {
        const declared = extractCandidates(item, { salt: state.salt });
        const candidates = [...declared, ...(await suggestionsFor(item, declared))].filter((c) => !dismissed.has(`note-${c.noteRef}`));
        const set = stageCandidates(candidates, { ...opts.record, hex: hex ?? undefined, existing, now: startedAt }, { changes });
        for (const c of set.changes) {
          if (!changes.includes(c)) {
            origins[c.id] = originKey(item);
            proposed++;
          }
        }
        changes = set.changes;
      }
      state.pending = { changes };
      state.origins = origins;
      state.lastScan = startedAt;
      await opts.save(state);
      const kept = new Set(changes.map((c) => c.id));
      return { notes: items.length, proposed, dropped: fromChanged.filter((id) => !kept.has(id)).length, ...(suggestFailed ? { suggestFailed } : {}) };
    });

  const approve = (ids: readonly string[]) =>
    serial(async () => {
      const wanted = new Set(ids);
      const outcomes = await applyChangeset(state.pending, wanted, {
        get: async () => null,
        put: (holon, _lens, record) => ports.publish(holon, record),
      });
      const done = new Set(outcomes.filter((o) => o.ok).map((o) => o.id));
      for (const c of state.pending.changes) {
        if (!done.has(c.id)) continue;
        const origin = state.origins[c.id];
        const recordId = String((c.after as Quest).id);
        const suggested = state.suggestions[origin]?.candidates.some((s) => noteRecordId(s) === recordId);
        if (origin) state.published[recordId] = { origin, title: String((c.after as Quest).title ?? ''), ...(suggested ? { suggested: true } : {}) };
      }
      state.pending = { changes: state.pending.changes.filter((c) => !done.has(c.id)) };
      for (const id of done) delete state.origins[id];
      await opts.save(state);
      return outcomes;
    });

  const dismiss = (ids: readonly string[]) =>
    serial(async () => {
      const gone = new Set(ids.filter((id) => state.pending.changes.some((c) => c.id === id)));
      state.pending = { changes: state.pending.changes.filter((c) => !gone.has(c.id)) };
      for (const id of gone) delete state.origins[id];
      state.dismissed = [...new Set([...state.dismissed, ...gone])];
      await opts.save(state);
      return gone.size;
    });

  return { scan, pending: () => state.pending.changes, approve, dismiss };
}
