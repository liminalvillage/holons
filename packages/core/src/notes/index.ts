// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/notes — private notes onto the needs and offers network.
 *
 * A `NoteSource` (a Markdown vault, …) hands over notes; `extractCandidates`
 * reads what each declares the person needs or could give; `stageCandidates`
 * turns them into need and offer records, each redacted by a
 * `DisclosurePolicy`, staged in an `@holons/core/actions` changeset for the
 * person to approve. Only `applyChangeset` writes. Who sees a record, once
 * written, is the holon's federation and privacy, not this. A group's
 * knowledge graph is a separate, optional layer. See
 * docs/second-brain-bridge.md.
 */

export type {
  NoteCandidate,
  Note,
  NoteRef,
  NoteSource,
  CandidateKind,
  DisclosurePolicy,
  Frontmatter,
  FrontmatterValue,
} from './types.js';

export { parseNote, parseFrontmatter, listOf, type ParsedNote } from './frontmatter.js';

export { createMarkdownSource, type MarkdownSourceOptions, type VaultFs } from './markdown.js';

export {
  noteRefOf,
  extractCandidates,
  normalizeUnit,
  parseInline,
  scanCandidates,
  type ExtractOptions,
} from './extract.js';

export {
  noteRecordId,
  candidateToRecord,
  disclosedHex,
  disclosedTags,
  type RecordContext,
} from './record.js';

export {
  NOTE_NEED_ACTION,
  NOTE_OFFER_ACTION,
  stageCandidate,
  stageCandidates,
  type StageContext,
} from './stage.js';
