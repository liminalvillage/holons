// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/moderation — pure rules: the block list, hidden cards, and
// the one filter every surface runs its cards through.

import { sourceRef } from '../holosphere/provenance.js';
import {
	REPORT_REASONS,
	type BlockEntry,
	type HideEntry,
	type ItemRef,
	type ModerationEntry,
	type ModerationView,
	type ReportInput,
	type ReportReason,
	type ReportRecord
} from './types.js';

/** Lens of the person's own holon holding their blocks and hidden cards. */
export const MODERATION_LENS = 'moderation';
/** Lens of the content's holon holding reports about it. */
export const REPORTS_LENS = 'reports';

/** Longest note a report keeps. */
export const REPORT_NOTE_MAX = 1000;
const TITLE_MAX = 120;

/** One spelling per id: trimmed, lower-cased (key hex is lower-case; Telegram ids are digits). */
export function normId(id: unknown): string {
	if (id == null) return '';
	if (typeof id === 'object') {
		const o = id as { id?: unknown };
		return o.id == null ? '' : normId(o.id);
	}
	return String(id).trim().toLowerCase();
}

/**
 * Canonical id for a card's address. Colon-joined, never slash-joined: it
 * becomes part of a record key, where a `/` would corrupt the soul path.
 */
export function itemRefId(ref: ItemRef): string {
	return `${ref.holon}:${ref.lens}:${ref.key}`;
}

/** Where a displayed record lives: its source holon for a partner's copy or a hologram, else `holon`. */
export function refOf(record: unknown, ctx: { holon: string; lens: string }): ItemRef | null {
	const r = record as { id?: unknown } | null;
	if (!r || typeof r !== 'object' || r.id == null || r.id === '') return null;
	const local = String(r.id);
	const src = sourceRef(r, local);
	return { holon: String(src?.holon ?? ctx.holon), lens: ctx.lens, key: String(src?.key ?? local) };
}

function clip(text: unknown, max: number): string | undefined {
	if (typeof text !== 'string') return undefined;
	const t = text.trim();
	if (!t) return undefined;
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** A block entry for `person`. */
export function buildBlockEntry(
	person: string | number,
	opts: { name?: string; aliases?: Array<string | number>; now?: number } = {}
): BlockEntry {
	const id = normId(person);
	if (!id) throw new Error('moderation: a block needs a person');
	const aliases = [...new Set((opts.aliases ?? []).map(normId).filter((a) => a && a !== id))];
	const name = clip(opts.name, TITLE_MAX);
	return {
		id: `person:${id}`,
		kind: 'person',
		person: id,
		...(aliases.length ? { aliases } : {}),
		...(name ? { name } : {}),
		at: opts.now ?? Date.now()
	};
}

/** A hide entry for one card. */
export function buildHideEntry(ref: ItemRef, opts: { title?: string; now?: number } = {}): HideEntry {
	if (!ref?.holon || !ref.lens || ref.key == null || ref.key === '') {
		throw new Error('moderation: a hidden card needs its holon, lens and key');
	}
	const r = { holon: String(ref.holon), lens: String(ref.lens), key: String(ref.key) };
	const title = clip(opts.title, TITLE_MAX);
	return { id: `item:${itemRefId(r)}`, kind: 'item', ...r, ...(title ? { title } : {}), at: opts.now ?? Date.now() };
}

/** The same entry, withdrawn (unblocked / shown again) at `now`. */
export function withdrawEntry<E extends ModerationEntry>(entry: E, now = Date.now()): E {
	return { ...entry, removed: true, at: Math.max(now, (entry.at ?? 0) + 1) };
}

function isEntry(e: unknown): e is ModerationEntry {
	const r = e as Partial<ModerationEntry> & { _deleted?: unknown };
	if (!r || typeof r !== 'object' || r._deleted === true || typeof r.id !== 'string') return false;
	if (r.kind === 'person') return typeof (r as BlockEntry).person === 'string' && !!(r as BlockEntry).person;
	if (r.kind === 'item') return !!(r as HideEntry).holon && !!(r as HideEntry).lens && (r as HideEntry).key != null;
	return false;
}

/**
 * Fold any number of entry lists (the relay's read, this device's copy)
 * into one: per id, the newest change wins — so an unblock made after a
 * block stays unblocked wherever it is read. Withdrawn entries are kept.
 */
export function mergeEntries(...lists: unknown[]): ModerationEntry[] {
	const out = new Map<string, ModerationEntry>();
	for (const list of lists) {
		if (!Array.isArray(list)) continue;
		for (const e of list) {
			if (!isEntry(e)) continue;
			const cur = out.get(e.id);
			if (!cur || (e.at ?? 0) >= (cur.at ?? 0)) out.set(e.id, e);
		}
	}
	return [...out.values()];
}

/** The live (not withdrawn) blocks, newest first — what a "Blocked people" list shows. */
export function blockedPeople(entries: unknown): BlockEntry[] {
	return mergeEntries(entries)
		.filter((e): e is BlockEntry => e.kind === 'person' && !e.removed)
		.sort((a, b) => b.at - a.at);
}

/** The live hidden cards, newest first. */
export function hiddenItems(entries: unknown): HideEntry[] {
	return mergeEntries(entries)
		.filter((e): e is HideEntry => e.kind === 'item' && !e.removed)
		.sort((a, b) => b.at - a.at);
}

/** The view a person's surfaces filter against. Tolerant of any read. */
export function moderationView(entries: unknown): ModerationView {
	const blocked = new Set<string>();
	const hidden = new Set<string>();
	for (const e of mergeEntries(entries)) {
		if (e.removed) continue;
		if (e.kind === 'person') {
			blocked.add(e.person);
			for (const a of e.aliases ?? []) blocked.add(normId(a));
		} else {
			hidden.add(itemRefId(e));
		}
	}
	return { blocked, hidden };
}

/** Nothing blocked, nothing hidden. */
export const EMPTY_MODERATION: ModerationView = Object.freeze({
	blocked: new Set<string>(),
	hidden: new Set<string>()
}) as ModerationView;

/** Is this person blocked? Accepts an id or a `{ id }` person. */
export function isBlocked(view: ModerationView, person: unknown): boolean {
	const id = normId(person);
	return !!id && view.blocked.has(id);
}

/**
 * The people a record names as its author, across every lens's shape:
 * tasks/offers/needs (`initiator`), library (`createdBy`), announcements
 * (`user`), appreciations (`from`), chat messages and anything else
 * (`author`, `authorId`, `owner`, `creator`).
 */
export function authorsOf(record: unknown): string[] {
	const r = record as Record<string, unknown> | null;
	if (!r || typeof r !== 'object') return [];
	const out = new Set<string>();
	for (const field of ['initiator', 'createdBy', 'user', 'from', 'author', 'authorId', 'owner', 'creator']) {
		const v = r[field];
		if (v == null) continue;
		const id = normId(v);
		if (id) out.add(id);
	}
	return [...out];
}

/** The people fields a card lists faces from. */
const PEOPLE_FIELDS = ['participants', 'hosts', 'assignees', 'appreciation'] as const;

/** `people` without the blocked ones (ids or `{ id }` people). Same array when nothing changes. */
export function withoutBlocked<T>(people: readonly T[], view: ModerationView): T[] {
	if (!view.blocked.size) return people as T[];
	const kept = people.filter((p) => !isBlocked(view, p));
	return kept.length === people.length ? (people as T[]) : kept;
}

/** Is this record hidden from the person's views — written by someone blocked, or a hidden card? */
export function isModerated(record: unknown, view: ModerationView, ctx: { holon: string; lens: string }): boolean {
	if (!view.blocked.size && !view.hidden.size) return false;
	if (view.blocked.size && authorsOf(record).some((a) => view.blocked.has(a))) return true;
	if (view.hidden.size) {
		const ref = refOf(record, ctx);
		if (ref && view.hidden.has(itemRefId(ref))) return true;
	}
	return false;
}

/**
 * The one filter every surface runs a lens's records through before it
 * renders them: drops what `isModerated` says, and takes blocked people's
 * faces off the cards that stay. Records are returned as-is unless a face
 * was removed (then a shallow copy), so unchanged lists keep their identity.
 */
export function filterModerated<T>(records: readonly T[], view: ModerationView, ctx: { holon: string; lens: string }): T[] {
	if (!view.blocked.size && !view.hidden.size) return records as T[];
	const out: T[] = [];
	for (const rec of records) {
		if (isModerated(rec, view, ctx)) continue;
		if (!view.blocked.size || !rec || typeof rec !== 'object') {
			out.push(rec);
			continue;
		}
		let copy: Record<string, unknown> | null = null;
		for (const f of PEOPLE_FIELDS) {
			const list = (rec as Record<string, unknown>)[f];
			if (!Array.isArray(list)) continue;
			const kept = withoutBlocked(list, view);
			if (kept !== list) {
				copy ??= { ...(rec as Record<string, unknown>) };
				copy[f] = kept;
			}
		}
		out.push((copy ?? rec) as T);
	}
	return out;
}

// ── Reports ────────────────────────────────────────────────────────────────

/** One report per person per card. */
export function reportId(reporter: string | number, ref: ItemRef): string {
	return `${normId(reporter)}:${itemRefId(ref)}`;
}

/** A known reason, else `other`. */
export function reportReason(reason: unknown): ReportReason {
	const r = String(reason ?? '').trim().toLowerCase();
	return (REPORT_REASONS as readonly string[]).includes(r) ? (r as ReportReason) : 'other';
}

/** The report record a surface's form becomes. Throws on a report without a card or a reporter. */
export function buildReport(input: ReportInput, opts: { now?: number; authorKey?: string } = {}): ReportRecord {
	const t = input.target;
	if (!t?.holon || !t.lens || t.key == null || t.key === '') throw new Error('moderation: a report needs the card it is about');
	const reporter = normId(input.reporter);
	if (!reporter) throw new Error('moderation: a report needs a reporter');
	const target = { holon: String(t.holon), lens: String(t.lens), key: String(t.key) };
	const note = clip(input.note, REPORT_NOTE_MAX);
	const title = clip(input.title, TITLE_MAX);
	const author = normId(input.author);
	const authorName = clip(input.authorName, TITLE_MAX);
	const reporterName = clip(input.reporterName, TITLE_MAX);
	const authorKey = /^[0-9a-f]{64}$/i.test(opts.authorKey ?? '') ? opts.authorKey!.toLowerCase() : undefined;
	return {
		id: reportId(reporter, target),
		...target,
		reason: reportReason(input.reason),
		...(note ? { note } : {}),
		...(title ? { title } : {}),
		...(author ? { author } : {}),
		...(authorName ? { authorName } : {}),
		...(authorKey ? { authorKey } : {}),
		reporter,
		...(reporterName ? { reporterName } : {}),
		at: opts.now ?? Date.now(),
		status: 'open'
	};
}

/** Open reports first (newest first), then the settled ones (most recently settled first). */
export function sortReports(reports: readonly ReportRecord[]): ReportRecord[] {
	return [...reports].sort((a, b) => {
		const ao = a.status === 'open' ? 0 : 1;
		const bo = b.status === 'open' ? 0 : 1;
		if (ao !== bo) return ao - bo;
		return (b.resolvedAt ?? b.at) - (a.resolvedAt ?? a.at);
	});
}

/** How many reports still wait for an answer. */
export function openReportCount(reports: readonly ReportRecord[]): number {
	return reports.filter((r) => r.status === 'open').length;
}
