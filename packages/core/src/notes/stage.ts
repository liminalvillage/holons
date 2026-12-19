// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Nothing a second brain holds leaves it on its own: each candidate is
// staged as a creation in the same changeset the kiosk's review drawer
// shows (`@holons/core/actions`), and only `applyChangeset` — on the
// person's touch — writes it. The staged record is already the redacted
// one, so the preview is exactly what will be public.

import type { Changeset, FieldDiff, StagedChange } from '../actions/stage.js';
import type { Quest } from '../tasks/types.js';
import { noteRecordId, candidateToRecord, type RecordContext } from './record.js';
import type { NoteCandidate } from './types.js';

export const NOTE_NEED_ACTION = 'note_need';
export const NOTE_OFFER_ACTION = 'note_offer';

export interface StageContext extends RecordContext {
  /** Record ids already in the holon: their candidates are not staged again. */
  existing?: ReadonlySet<string>;
}

const PREVIEW_FIELDS = ['title', 'category', 'demand', 'supply', 'mode', 'description', 'tags', 'hex', 'expiresAt'] as const;

function diffOf(record: Quest): FieldDiff[] {
  const out: FieldDiff[] = [];
  for (const field of PREVIEW_FIELDS) {
    const after = (record as Record<string, unknown>)[field];
    if (after == null || (Array.isArray(after) && !after.length) || after === '') continue;
    out.push({ field, before: undefined, after });
  }
  return out;
}

function warningsOf(c: NoteCandidate, record: Quest, ctx: StageContext): string[] {
  const w: string[] = [];
  if (c.suggested) w.push('Suggested by AI from your note: check the title and the amount.');
  if (!c.category) w.push('No category: matching relies on the title alone.');
  if (record.description) w.push("The note's text will be public.");
  const shared = Array.isArray(record.tags) ? record.tags.length : 0;
  if (shared) w.push(`${shared} tag${shared === 1 ? '' : 's'} will be public.`);
  if (!record.hex && ctx.hex) w.push('The location was left out: it is not a valid H3 cell.');
  return w;
}

/** The staged creation for one candidate. */
export function stageCandidate(c: NoteCandidate, ctx: StageContext): StagedChange {
  const record = candidateToRecord(c, ctx) as Quest;
  const holon = String(ctx.holonId);
  return {
    id: `note-${c.noteRef}`,
    action: c.kind === 'need' ? NOTE_NEED_ACTION : NOTE_OFFER_ACTION,
    holon,
    key: String(record.id),
    localId: String(record.id),
    lens: 'quests',
    kind: 'create',
    title: `${c.kind === 'need' ? 'Ask for' : 'Offer'} ${c.title}`,
    op: { type: 'create', task: record },
    before: null,
    after: record,
    diff: diffOf(record),
    warnings: warningsOf(c, record, ctx),
  };
}

/**
 * Add the candidates to a changeset. A candidate whose record already exists,
 * or is already staged, is left out; a restaged one replaces its earlier
 * preview (the note changed since).
 */
export function stageCandidates(
  candidates: readonly NoteCandidate[],
  ctx: StageContext,
  changeset: Changeset = { changes: [] },
): Changeset {
  const changes = [...changeset.changes];
  for (const c of candidates) {
    if (ctx.existing?.has(noteRecordId(c))) continue;
    const staged = stageCandidate(c, ctx);
    const at = changes.findIndex((x) => x.id === staged.id);
    if (at >= 0) changes[at] = staged;
    else changes.push(staged);
  }
  return { changes };
}
