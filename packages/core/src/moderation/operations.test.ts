// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import {
	EMPTY_MODERATION,
	authorsOf,
	blockedPeople,
	buildBlockEntry,
	buildHideEntry,
	buildReport,
	filterModerated,
	hiddenItems,
	isBlocked,
	isModerated,
	itemRefId,
	mergeEntries,
	moderationView,
	normId,
	openReportCount,
	refOf,
	reportId,
	reportReason,
	sortReports,
	withdrawEntry,
	withoutBlocked
} from './operations.js';
import type { ReportRecord } from './types.js';

const HEX = 'a'.repeat(64);
const REF = { holon: '-1001', lens: 'quests', key: 'q1' };

describe('ids', () => {
	it('normalises ids and people to one spelling', () => {
		expect(normId(' 42 ')).toBe('42');
		expect(normId(42)).toBe('42');
		expect(normId({ id: HEX.toUpperCase() })).toBe(HEX);
		expect(normId(null)).toBe('');
		expect(normId({})).toBe('');
	});
	it('card ids are colon-joined (soul-path safe)', () => {
		expect(itemRefId(REF)).toBe('-1001:quests:q1');
		expect(reportId(7, REF)).toBe('7:-1001:quests:q1');
	});
	it('a card lives in its source holon when it is a partner copy or hologram', () => {
		expect(refOf({ id: 'q1' }, { holon: 'H', lens: 'quests' })).toEqual({ holon: 'H', lens: 'quests', key: 'q1' });
		expect(refOf({ id: 'q1', _federation: { origin: 'P' } }, { holon: 'H', lens: 'quests' })).toEqual({ holon: 'P', lens: 'quests', key: 'q1' });
		expect(
			refOf({ id: 'local', _hologram: { isHologram: true, sourceHolon: 'S', sourceKey: 'src' } }, { holon: 'H', lens: 'quests' })
		).toEqual({ holon: 'S', lens: 'quests', key: 'src' });
		expect(refOf({}, { holon: 'H', lens: 'quests' })).toBeNull();
	});
});

describe('entries', () => {
	it('builds block entries with deduped aliases and a name', () => {
		const e = buildBlockEntry(42, { name: ' Mallory ', aliases: [HEX, '42', HEX], now: 10 });
		expect(e).toEqual({ id: 'person:42', kind: 'person', person: '42', aliases: [HEX], name: 'Mallory', at: 10 });
		expect(() => buildBlockEntry('')).toThrow();
	});
	it('builds hide entries and refuses an incomplete address', () => {
		expect(buildHideEntry(REF, { title: 'Spam', now: 5 })).toEqual({
			id: 'item:-1001:quests:q1',
			kind: 'item',
			...REF,
			title: 'Spam',
			at: 5
		});
		expect(() => buildHideEntry({ holon: '', lens: 'quests', key: 'x' })).toThrow();
	});
	it('the newest change per id wins; withdrawn entries are kept but not live', () => {
		const block = buildBlockEntry(42, { now: 10 });
		const unblock = withdrawEntry(block, 20);
		expect(mergeEntries([block], [unblock])).toEqual([unblock]);
		expect(mergeEntries([unblock], [block])).toEqual([unblock]);
		expect(blockedPeople([block, unblock])).toEqual([]);
		const reblock = buildBlockEntry(42, { now: 30 });
		expect(blockedPeople([block, unblock, reblock])).toEqual([reblock]);
	});
	it('a withdrawal is always newer than what it withdraws, even with a slow clock', () => {
		const block = buildBlockEntry(42, { now: 100 });
		expect(withdrawEntry(block, 50).at).toBe(101);
	});
	it('tolerates junk, tombstones and non-arrays', () => {
		expect(mergeEntries(null, 'x', [null, { id: 'person:1', kind: 'person' }, { id: 'person:2', kind: 'person', person: '2', at: 1, _deleted: true }])).toEqual([]);
		expect(hiddenItems([buildHideEntry(REF, { now: 1 })])).toHaveLength(1);
	});
});

describe('the view and its filter', () => {
	const view = moderationView([
		buildBlockEntry(42, { aliases: [HEX], now: 1 }),
		buildHideEntry({ holon: 'P', lens: 'quests', key: 'hidden' }, { now: 1 })
	]);

	it('collects blocked ids (with aliases) and hidden cards', () => {
		expect([...view.blocked].sort()).toEqual(['42', HEX]);
		expect([...view.hidden]).toEqual(['P:quests:hidden']);
		expect(isBlocked(view, { id: 42 })).toBe(true);
		expect(isBlocked(view, 7)).toBe(false);
	});

	it('finds the author in every lens shape', () => {
		expect(authorsOf({ initiator: { id: 42 } })).toEqual(['42']);
		expect(authorsOf({ createdBy: 42 })).toEqual(['42']);
		expect(authorsOf({ user: { id: 42 } })).toEqual(['42']);
		expect(authorsOf({ from: { id: 42 }, author: HEX })).toEqual(['42', HEX]);
		expect(authorsOf(null)).toEqual([]);
	});

	it("drops a blocked person's records and hidden cards; keeps the rest untouched", () => {
		const mine = { id: 'a', initiator: { id: 1 } };
		const theirs = { id: 'b', initiator: { id: 42 } };
		const byKey = { id: 'c', author: HEX };
		const hidden = { id: 'hidden', _federation: { origin: 'P' } };
		const sameKeyElsewhere = { id: 'hidden' }; // local record with the same key: a different card
		const out = filterModerated([mine, theirs, byKey, hidden, sameKeyElsewhere], view, { holon: 'H', lens: 'quests' });
		expect(out).toEqual([mine, sameKeyElsewhere]);
		expect(out[0]).toBe(mine);
		expect(isModerated(theirs, view, { holon: 'H', lens: 'quests' })).toBe(true);
	});

	it("takes blocked people's faces off cards that stay", () => {
		const card = { id: 'a', initiator: { id: 1 }, participants: [{ id: 42 }, { id: 2 }], hosts: ['42'], assignees: ['3'] };
		const [out] = filterModerated([card], view, { holon: 'H', lens: 'quests' });
		expect(out.participants).toEqual([{ id: 2 }]);
		expect(out.hosts).toEqual([]);
		expect(out.assignees).toBe(card.assignees);
		expect(card.participants).toHaveLength(2); // the original is never mutated
		expect(withoutBlocked([{ id: 2 }], view)).toEqual([{ id: 2 }]);
	});

	it('an empty view returns the same list', () => {
		const list = [{ id: 'a', initiator: { id: 42 } }];
		expect(filterModerated(list, EMPTY_MODERATION, { holon: 'H', lens: 'quests' })).toBe(list);
	});
});

describe('reports', () => {
	it('builds a report: reason folded to a known one, note trimmed and capped', () => {
		const r = buildReport(
			{ target: REF, reason: 'SPAM', note: `  ${'x'.repeat(2000)}  `, title: 'Buy now', author: 42, reporter: 7, reporterName: 'Ann' },
			{ now: 100, authorKey: HEX.toUpperCase() }
		);
		expect(r).toMatchObject({ id: '7:-1001:quests:q1', ...REF, reason: 'spam', title: 'Buy now', author: '42', authorKey: HEX, reporter: '7', reporterName: 'Ann', at: 100, status: 'open' });
		expect(r.note).toHaveLength(1000);
		expect(reportReason('nonsense')).toBe('other');
		expect(() => buildReport({ target: REF, reason: 'spam', reporter: '' })).toThrow();
		expect(() => buildReport({ target: { ...REF, key: '' }, reason: 'spam', reporter: 1 })).toThrow();
	});
	it('drops an author key that is not a key', () => {
		expect(buildReport({ target: REF, reason: 'abuse', reporter: 1 }, { authorKey: 'nope' }).authorKey).toBeUndefined();
	});
	it('sorts open first and counts them', () => {
		const base = { ...REF, reason: 'spam' as const, reporter: '1' };
		const list: ReportRecord[] = [
			{ ...base, id: 'a', at: 1, status: 'dismissed', resolvedAt: 50 },
			{ ...base, id: 'b', at: 2, status: 'open' },
			{ ...base, id: 'c', at: 3, status: 'open' }
		];
		expect(sortReports(list).map((r) => r.id)).toEqual(['c', 'b', 'a']);
		expect(openReportCount(list)).toBe(2);
	});
});
