// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A second brain is a private store of notes — an Obsidian vault, a folder
// of Markdown, the person's own sealed holon. The bridge reads it through a
// `NoteSource`, finds what the person needs and what they could give
// (`NoteCandidate`), and stages each one as a need or offer record the
// person approves before anything leaves. Nothing here reads a disk or a
// relay: sources bring their own I/O.

/** A scalar or list as it appears in a note's frontmatter. */
export type FrontmatterValue = string | number | boolean | null | Array<string | number | boolean>;

export type Frontmatter = Record<string, FrontmatterValue>;

/** Where an item lives in its source: never published, only hashed. */
export interface NoteRef {
  /** The source's name (`vault`, `holon:235114395`, …). */
  source: string;
  /** The item's id in that source — a vault-relative path for Markdown. */
  id: string;
}

/** One note, as a source hands it over. */
export interface Note {
  ref: NoteRef;
  title: string;
  /** The note's text without its frontmatter. */
  body: string;
  frontmatter: Frontmatter;
  /** Last change, ms since epoch. */
  updatedAt: number;
}

/** A private store of notes the bridge reads. */
export interface NoteSource {
  readonly name: string;
  /** The items changed after `since` (ms since epoch); all items when absent. */
  scan(since?: number): Promise<Note[]>;
}

export type CandidateKind = 'need' | 'offer';

/**
 * Something a note says the person needs or could give, before any
 * disclosure decision. Carries the whole private context (`description`,
 * `tags`); `toRecord` decides what of it goes public.
 */
export interface NoteCandidate {
  kind: CandidateKind;
  title: string;
  category?: string;
  quantity: number;
  unit: string;
  itemType?: 'good' | 'service';
  /** Private context from the note. Public only when the policy says so. */
  description?: string;
  /** The note's tags. Public only when the policy says so. */
  tags: string[];
  /** Expiry, ms since epoch. */
  expiresAt?: number;
  urgency?: 'urgent';
  /** For an offer: give, lend or sell. */
  mode?: 'give' | 'lend' | 'sell';
  /** Read out of free text by a model (`suggest.ts`), not declared by the person. */
  suggested?: boolean;
  /**
   * Opaque, salted hash of where the candidate came from. Stable while the
   * note keeps its path and the line keeps its title; the published record's
   * id derives from it, so a rescan never duplicates a record.
   */
  noteRef: string;
  /** Where it came from. Private: never copied onto a record. */
  origin: { ref: NoteRef; line?: number };
}

/**
 * What of a candidate may leave the notes. The title, category and amount
 * always go (they are what a match needs, and the person approves each
 * record); the rest only when asked for.
 */
export interface DisclosurePolicy {
  /** Publish the note's text as the description. Default false. */
  shareDescription?: boolean;
  /** Publish tags: none (default), all, or only those listed. */
  shareTags?: boolean | readonly string[];
  /**
   * Publish at this H3 resolution at most: a finer hex is coarsened to its
   * parent, so a record never says more about where the person is.
   */
  maxHexResolution?: number;
}
