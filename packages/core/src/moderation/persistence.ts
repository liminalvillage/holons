// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/moderation — Holosphere persistence: the person's block list
// in their own holon, reports in the content's holon, and an ambassador's
// answer to a report.

import type { HoloSphere } from 'holosphere';
import { eventToItem } from 'holosphere/nostr-events.js';
import { resolveHolonAuthority } from '../holosphere/authority.js';
import { may } from '../holosphere/capabilities.js';
import type { NostrSigner } from '../holosphere/signers.js';
import { removeSeat } from '../holons/index.js';
import { isLocked, lock } from '../privacy/audience.js';
import { removeHolonMember } from '../protocol/founding.js';
import { deleteTaskWithCascade } from '../tasks/deletion.js';
import {
	MODERATION_LENS,
	REPORTS_LENS,
	blockedPeople,
	buildBlockEntry,
	buildHideEntry,
	buildReport,
	mergeEntries,
	moderationView,
	normId,
	sortReports,
	withdrawEntry
} from './operations.js';
import type {
	BlockEntry,
	HideEntry,
	ItemRef,
	ModerationDB,
	ModerationEntry,
	ModerationView,
	ReportInput,
	ReportRecord,
	ReportStatus
} from './types.js';

type StoreHost = HoloSphere & {
	store?: {
		listEventIds(holon: string | null, lens: string): string[];
		getEvents(holon: string | null, lens: string, id: string): Array<{ pubkey: string; created_at: number }>;
	};
};

/** Seals the person's `moderation` lens; injectable so a surface (or a test) can skip it. */
export type SealFn = (hs: HoloSphere, holon: string) => Promise<unknown>;

/**
 * Make the block list private when the key may lock the person's holon:
 * nobody but the person (and their linked keys) can read who they blocked.
 * Best-effort — a key that cannot lock it (a kiosk's device key acting for a
 * Telegram person) still blocks; the list is then readable like any lens.
 */
export const sealModerationLens: SealFn = async (hs, holon) => {
	const scope = { holon, lens: MODERATION_LENS };
	if (await isLocked(hs, scope)) return;
	await lock(hs, scope);
};

interface WriteOpts {
	now?: number;
	/** Seal the lens behind the write (default: `sealModerationLens`, not awaited); `false` to skip. */
	seal?: SealFn | false;
}

async function writeEntry(db: ModerationDB, holon: string, entry: ModerationEntry, opts: WriteOpts): Promise<void> {
	await db.put(holon, MODERATION_LENS, entry);
	const seal = opts.seal === undefined ? sealModerationLens : opts.seal;
	// Sealing waits on the relays (keys, grants): it runs behind the write, so
	// a slow or refused lock never holds up the block itself.
	if (seal) {
		void Promise.resolve()
			.then(() => seal(db as HoloSphere, holon))
			.catch((err) => console.warn('[moderation] block list left unsealed:', (err as Error)?.message));
	}
}

function personHolon(holon: string | number): string {
	const h = String(holon ?? '').trim();
	if (!h) throw new Error('moderation: no personal holon to keep the list in');
	return h;
}

/** Every entry of the person's list, withdrawn ones included (for merging with a local copy). */
export async function getModerationEntries(db: ModerationDB, holon: string | number): Promise<ModerationEntry[]> {
	try {
		return mergeEntries(await db.getAll(personHolon(holon), MODERATION_LENS));
	} catch {
		return [];
	}
}

/** The person's view, ready for `filterModerated`. */
export async function loadModerationView(db: ModerationDB, holon: string | number): Promise<ModerationView> {
	return moderationView(await getModerationEntries(db, holon));
}

/** Block a person from `holon`'s (the blocker's own holon) views. */
export async function blockPerson(
	db: ModerationDB,
	holon: string | number,
	person: string | number,
	opts: WriteOpts & { name?: string; aliases?: Array<string | number> } = {}
): Promise<BlockEntry> {
	const entry = buildBlockEntry(person, opts);
	await writeEntry(db, personHolon(holon), entry, opts);
	return entry;
}

/** Unblock: the entry stays, withdrawn, so the newer word wins everywhere. Null when they were not blocked. */
export async function unblockPerson(
	db: ModerationDB,
	holon: string | number,
	person: string | number,
	opts: WriteOpts = {}
): Promise<BlockEntry | null> {
	const id = `person:${normId(person)}`;
	const cur = blockedPeople(await getModerationEntries(db, holon)).find((e) => e.id === id);
	if (!cur) return null;
	const entry = withdrawEntry(cur, opts.now);
	await writeEntry(db, personHolon(holon), entry, opts);
	return entry;
}

/** Hide one card from the person's views. */
export async function hideItem(
	db: ModerationDB,
	holon: string | number,
	ref: ItemRef,
	opts: WriteOpts & { title?: string } = {}
): Promise<HideEntry> {
	const entry = buildHideEntry(ref, opts);
	await writeEntry(db, personHolon(holon), entry, opts);
	return entry;
}

/** Show a hidden card again. */
export async function unhideItem(db: ModerationDB, holon: string | number, ref: ItemRef, opts: WriteOpts = {}): Promise<HideEntry> {
	const entry = withdrawEntry(buildHideEntry(ref, { now: opts.now }), opts.now);
	await writeEntry(db, personHolon(holon), entry, opts);
	return entry;
}

// ── Reports ────────────────────────────────────────────────────────────────

/** The key that first signed a record, read off the local store; undefined when unknown. */
export function firstSignerOf(hs: HoloSphere, ref: ItemRef): string | undefined {
	try {
		const events = (hs as StoreHost).store?.getEvents(ref.holon, ref.lens, ref.key) ?? [];
		const first = [...events].sort((a, b) => a.created_at - b.created_at)[0];
		return first?.pubkey ? String(first.pubkey).toLowerCase() : undefined;
	} catch {
		return undefined;
	}
}

export interface ReportResult {
	report: ReportRecord;
	/** The hide entry written to the reporter's holon, when one was given. */
	hidden: HideEntry | null;
}

/**
 * File a report in the holon the content lives in, and — when the reporter's
 * own holon is given — hide the card from their views at once.
 */
export async function reportContent(
	hs: HoloSphere,
	input: ReportInput,
	opts: WriteOpts & { reporterHolon?: string | number | null } = {}
): Promise<ReportResult> {
	const report = buildReport(input, { now: opts.now, authorKey: firstSignerOf(hs, input.target) });
	await hs.put(report.holon, REPORTS_LENS, report);
	let hidden: HideEntry | null = null;
	if (opts.reporterHolon != null && String(opts.reporterHolon).trim()) {
		hidden = await hideItem(hs, opts.reporterHolon, input.target, { ...opts, title: input.title });
	}
	return { report, hidden };
}

const STATUSES: readonly ReportStatus[] = ['open', 'dismissed', 'removed', 'blocked'];

/**
 * The reports of a holon. A report itself counts from anyone (whoever can
 * see a card may flag it); its answer counts only from a key that was an
 * ambassador of the holon when it signed (the `moderation` capability) — a
 * reporter cannot close their own report, nor the author someone else's.
 * A holon nobody speaks for takes every answer.
 */
export async function listReports(hs: HoloSphere, holon: string, opts: { includeSettled?: boolean } = {}): Promise<ReportRecord[]> {
	try {
		await hs.getAll(holon, REPORTS_LENS); // sync the lens into the store
	} catch {
		/* nothing readable: what the store holds decides */
	}
	const store = (hs as StoreHost).store;
	if (!store) return [];
	const { actors } = resolveHolonAuthority(hs, holon);
	const out: ReportRecord[] = [];
	for (const id of store.listEventIds(holon, REPORTS_LENS)) {
		const events = [...store.getEvents(holon, REPORTS_LENS, id)].sort((a, b) => a.created_at - b.created_at);
		let base: ReportRecord | null = null;
		let answer: (ReportRecord & { _signer: string }) | null = null;
		for (const ev of events) {
			const item = eventToItem(ev as never) as (ReportRecord & { _deleted?: boolean }) | null;
			if (!item || item._deleted === true || typeof item.holon !== 'string') continue;
			const status = STATUSES.includes(item.status) ? item.status : 'open';
			const pub = String(ev.pubkey).toLowerCase();
			if (status === 'open') {
				if (!base) base = { ...item, status: 'open', signer: pub };
				continue;
			}
			const counts = !actors || may(actors.roleAt(pub, ev.created_at), 'moderation');
			if (counts) answer = { ...item, status, _signer: pub };
		}
		const report = base ?? (answer ? { ...answer } : null);
		if (!report) continue;
		const merged: ReportRecord = answer
			? {
					...report,
					status: answer.status,
					...(answer.resolvedBy ? { resolvedBy: answer.resolvedBy } : {}),
					...(answer.resolvedAt ? { resolvedAt: answer.resolvedAt } : {}),
					id: String(id)
				}
			: { ...report, status: 'open', id: String(id) };
		delete (merged as { _signer?: string })._signer;
		if (!opts.includeSettled && merged.status !== 'open') continue;
		out.push(merged);
	}
	return sortReports(out);
}

export type ReportAction = 'dismiss' | 'remove' | 'block';

export interface ResolveReportOptions {
	/** Who answered, as the surfaces know them. */
	by?: string | number;
	/** Signs the NIP-29 companions of the unseat for `block`; without it only the `_members` remove is written (by the instance's key). */
	signer?: NostrSigner;
	appName?: string;
	now?: number;
}

export interface ResolveReportResult {
	report: ReportRecord;
	/** The content was deleted from its holon. */
	removed: boolean;
	/** The author's key that was unseated, when one was. */
	unseated: string | null;
}

/** Delete a reported record through the lens's own delete (quests cascade to their holograms). */
async function removeContent(hs: HoloSphere, ref: ItemRef): Promise<boolean> {
	try {
		if (ref.lens === 'quests') return (await deleteTaskWithCascade(hs, ref.holon, ref.key)).sourceDeleted;
		await (hs as unknown as { delete(h: string, l: string, k: string): Promise<unknown> }).delete(ref.holon, ref.lens, ref.key);
		return true;
	} catch (err) {
		console.warn('[moderation] could not remove reported content:', (err as Error)?.message);
		return false;
	}
}

/**
 * An ambassador's answer to a report of `holon`:
 *   dismiss  nothing wrong — the report closes;
 *   remove   the content is deleted;
 *   block    the content is deleted AND its author's key is unseated from
 *            the holon (when the key is known).
 * Surfaces grey the buttons out unless `may(standing, 'moderation')`; an
 * answer signed by anyone else is recorded and ignored (`listReports`).
 */
export async function resolveReport(
	hs: HoloSphere,
	holon: string,
	reportIdOrRecord: string | ReportRecord,
	action: ReportAction,
	opts: ResolveReportOptions = {}
): Promise<ResolveReportResult> {
	const report =
		typeof reportIdOrRecord === 'string'
			? (await listReports(hs, holon, { includeSettled: true })).find((r) => r.id === reportIdOrRecord)
			: reportIdOrRecord;
	if (!report) throw new Error('moderation: no such report');
	let removed = false;
	let unseated: string | null = null;
	if (action === 'remove' || action === 'block') removed = await removeContent(hs, report);
	if (action === 'block') {
		const key = report.authorKey ?? (/^[0-9a-f]{64}$/.test(report.author ?? '') ? report.author : undefined);
		if (key) {
			try {
				// With a signer the NIP-29 companions go out too; without one the
				// instance's own key signs the `_members` remove.
				unseated = opts.signer
					? await removeSeat(hs, report.holon, key, opts.signer, { appName: opts.appName })
					: await removeHolonMember(hs, report.holon, key);
			} catch (err) {
				console.warn('[moderation] could not unseat the author:', (err as Error)?.message);
			}
		}
	}
	const status: ReportStatus = action === 'dismiss' ? 'dismissed' : action === 'remove' ? 'removed' : 'blocked';
	const { signer: _signer, ...stored } = report;
	void _signer;
	const answered: ReportRecord = {
		...stored,
		status,
		...(opts.by != null ? { resolvedBy: normId(opts.by) } : {}),
		resolvedAt: opts.now ?? Date.now()
	};
	await hs.put(holon, REPORTS_LENS, answered);
	return { report: answered, removed, unseated };
}
