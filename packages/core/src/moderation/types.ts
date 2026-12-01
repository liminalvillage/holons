// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/moderation — type definitions.
//
// Two things a person can do about content they do not want to see, and one
// thing a holon's ambassadors do about it:
//
//   block   a person-level list, kept in the PERSON's own holon (lens
//           `moderation`, sealed when the privacy layer lets the key lock
//           it). Everything a blocked person wrote, and their face and name
//           on other cards, drop out of that person's views. Shared data is
//           never touched: nobody else sees anything change.
//   hide    one card, in the same list: the reporter's own view drops a card
//           the moment they report it.
//   report  a record in the `reports` lens of the holon the content LIVES in
//           (its owner, never a viewer's copy), so that holon's ambassadors
//           see it. Anyone who can see a card may file one; only an
//           ambassador's answer (the `moderation` capability) settles it:
//           dismiss, remove the content, or remove it and unseat its author.

/** Where a record actually lives: its owner holon, lens and key. */
export interface ItemRef {
	holon: string;
	lens: string;
	key: string;
}

/** A blocked person, in the blocker's own `moderation` lens. */
export interface BlockEntry {
	/** `person:<id>` — one entry per blocked person. */
	id: string;
	kind: 'person';
	/** The person's id as the surfaces know it (Telegram id or key hex). */
	person: string;
	/** Other ids the same person is known by (their linked keys). */
	aliases?: string[];
	/** Their name when they were blocked, so the list can say who it is. */
	name?: string;
	/** Unix ms of the last change. */
	at: number;
	/** True once unblocked: kept, so a newer unblock beats an older block. */
	removed?: boolean;
}

/** A card hidden from the person's own views (after reporting it). */
export interface HideEntry extends ItemRef {
	/** `item:<holon>:<lens>:<key>`. */
	id: string;
	kind: 'item';
	/** A few words of the card, so a list can say what was hidden. */
	title?: string;
	at: number;
	removed?: boolean;
}

export type ModerationEntry = BlockEntry | HideEntry;

/** What a person's views filter against: built once, read on every card. */
export interface ModerationView {
	/** Normalised ids of blocked people (person ids and their aliases). */
	blocked: ReadonlySet<string>;
	/** `itemRefId`s of hidden cards. */
	hidden: ReadonlySet<string>;
}

/** Why a card is reported. Surfaces translate each one. */
export const REPORT_REASONS = ['spam', 'abuse', 'sexual', 'violence', 'illegal', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** What an ambassador decided. */
export type ReportStatus = 'open' | 'dismissed' | 'removed' | 'blocked';

/** A report, in the `reports` lens of the holon the content lives in. */
export interface ReportRecord extends ItemRef {
	/** `<reporter>:<holon>:<lens>:<key>` — one report per person per card. */
	id: string;
	reason: ReportReason;
	/** The reporter's own words (trimmed, capped). */
	note?: string;
	/** A few words of the card as the reporter saw it. */
	title?: string;
	/** The content's author as the card names them, when it does. */
	author?: string;
	authorName?: string;
	/** The key that first signed the content, read off the store when known. */
	authorKey?: string;
	/** Who reported, as the surfaces know them (Telegram id or key hex). */
	reporter: string;
	reporterName?: string;
	/** Unix ms the report was filed. */
	at: number;
	status: ReportStatus;
	/** Who settled it and when (unix ms) — present once it is not open. */
	resolvedBy?: string;
	resolvedAt?: number;
	/** The key that signed the record that counts — read off the envelope, never stored. */
	signer?: string;
}

/** The record a surface fills in to report a card. */
export interface ReportInput {
	target: ItemRef;
	reason: string;
	note?: string;
	title?: string;
	author?: string | number | null;
	authorName?: string;
	reporter: string | number;
	reporterName?: string;
}

/** Minimal Holosphere surface the block list needs. */
export interface ModerationDB {
	getAll(holonId: string, lens: string): Promise<unknown>;
	put(holonId: string, lens: string, value: unknown): Promise<unknown>;
}
