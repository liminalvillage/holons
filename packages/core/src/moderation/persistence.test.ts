// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { createHoloSphere } from '../holosphere/factory.js';
import { signerFromSecretKey } from '../holosphere/signers.js';
import { approveJoin, createHolon } from '../holons/index.js';
import { testKey } from '../protocol/testing.js';
import { MODERATION_LENS, REPORTS_LENS, filterModerated } from './operations.js';
import {
	blockPerson,
	getModerationEntries,
	hideItem,
	listReports,
	loadModerationView,
	reportContent,
	resolveReport,
	unblockPerson,
	unhideItem
} from './persistence.js';
import type { ModerationDB } from './types.js';

const APP = 'holons-test';
const founder = testKey();
const alice = testKey();
const mallory = testKey();
const signer = (sk: Uint8Array) => signerFromSecretKey(bytesToHex(sk));

function instance(sk = founder.sk) {
	const hs = createHoloSphere({ appName: APP, privateKey: bytesToHex(sk), store: { adapter: 'memory' } });
	(hs as unknown as { publishNostrEvents(e: unknown): void }).publishNostrEvents = () => {};
	(hs as unknown as { subscribeNostr(): () => void }).subscribeNostr = () => () => {};
	return hs;
}

/** A plain map-backed lens store for the block list (no signing involved). */
function memoryDb(): ModerationDB & { rows: Map<string, unknown> } {
	const rows = new Map<string, unknown>();
	return {
		rows,
		async getAll(holon, lens) {
			return [...rows.entries()].filter(([k]) => k.startsWith(`${holon}/${lens}/`)).map(([, v]) => v);
		},
		async put(holon, lens, value) {
			rows.set(`${holon}/${lens}/${(value as { id: string }).id}`, value);
		}
	};
}

describe('the block list lives in the person’s own holon', () => {
	it('block, unblock and hide round-trip through the `moderation` lens', async () => {
		const db = memoryDb();
		const seal = vi.fn(async () => {});
		await blockPerson(db, '7', 42, { name: 'Mallory', now: 10, seal });
		await vi.waitFor(() => expect(seal).toHaveBeenCalledWith(db, '7'));
		expect([...db.rows.keys()]).toEqual(['7/moderation/person:42']);
		expect((await loadModerationView(db, '7')).blocked.has('42')).toBe(true);

		expect(await unblockPerson(db, '7', 99, { seal: false })).toBeNull();
		await unblockPerson(db, '7', 42, { now: 20, seal: false });
		expect((await loadModerationView(db, '7')).blocked.size).toBe(0);
		expect(await getModerationEntries(db, '7')).toHaveLength(1); // kept, withdrawn

		const ref = { holon: '-1001', lens: 'quests', key: 'q1' };
		await hideItem(db, '7', ref, { title: 'x', now: 30, seal: false });
		expect((await loadModerationView(db, '7')).hidden.has('-1001:quests:q1')).toBe(true);
		await unhideItem(db, '7', ref, { now: 40, seal: false });
		expect((await loadModerationView(db, '7')).hidden.size).toBe(0);
	});

	it('a seal that fails never fails the block', async () => {
		const db = memoryDb();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await blockPerson(db, '7', 42, { seal: async () => { throw new Error('no key'); } });
		expect((await loadModerationView(db, '7')).blocked.has('42')).toBe(true);
		await vi.waitFor(() => expect(warn).toHaveBeenCalled());
		warn.mockRestore();
	});

	it('refuses to write without a personal holon, and reads nothing from a broken store', async () => {
		await expect(blockPerson(memoryDb(), '', 42, { seal: false })).rejects.toThrow();
		const broken: ModerationDB = { getAll: async () => { throw new Error('x'); }, put: async () => {} };
		expect(await getModerationEntries(broken, '7')).toEqual([]);
	});

	it('works on a real holosphere instance (a key holon of its own)', async () => {
		const hs = instance(alice.sk);
		await blockPerson(hs, alice.pk, mallory.pk, { seal: false });
		const view = await loadModerationView(hs, alice.pk);
		expect(view.blocked.has(mallory.pk)).toBe(true);
		const cards = [{ id: 'a', author: mallory.pk }, { id: 'b', author: alice.pk }];
		expect(filterModerated(cards, view, { holon: 'H', lens: 'quests' }).map((c) => c.id)).toEqual(['b']);
		expect(MODERATION_LENS).toBe('moderation');
		await hs.close();
	});
});

describe('reports go to the content’s holon; only an ambassador settles them', () => {
	it('anyone may report; a member cannot close it; an ambassador can', async () => {
		const hs = instance();
		const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP });
		await approveJoin(hs, H, alice.pk, signer(founder.sk), { appName: APP });
		await new Promise((r) => setTimeout(r, 1100)); // past the seat's second

		// Alice (a member) writes a card; Mallory (nobody here) reports it.
		await hs.login(bytesToHex(alice.sk));
		await hs.put(H, 'quests', { id: 'q1', title: 'Card', initiator: { id: alice.pk } });
		await hs.login(bytesToHex(mallory.sk));
		const { report, hidden } = await reportContent(
			hs,
			{ target: { holon: H, lens: 'quests', key: 'q1' }, reason: 'abuse', note: 'rude', title: 'Card', author: alice.pk, reporter: mallory.pk },
			{ reporterHolon: mallory.pk, seal: false, now: 1000 }
		);
		expect(report).toMatchObject({ holon: H, status: 'open', authorKey: alice.pk, reporter: mallory.pk });
		expect(hidden?.id).toBe(`item:${H}:quests:q1`);
		expect((await loadModerationView(hs, mallory.pk)).hidden.has(`${H}:quests:q1`)).toBe(true);

		let open = await listReports(hs, H);
		expect(open.map((r) => r.id)).toEqual([report.id]);
		expect(open[0].signer).toBe(mallory.pk);

		// The member's own "dismiss" is recorded and ignored.
		await new Promise((r) => setTimeout(r, 1100));
		await hs.login(bytesToHex(alice.sk));
		await hs.put(H, REPORTS_LENS, { ...report, status: 'dismissed', resolvedAt: 2000 });
		open = await listReports(hs, H);
		expect(open.map((r) => r.status)).toEqual(['open']);

		// The ambassador removes the card and unseats its author.
		await new Promise((r) => setTimeout(r, 1100));
		await hs.login(bytesToHex(founder.sk));
		const res = await resolveReport(hs, H, report.id, 'block', { by: 'founder', signer: signer(founder.sk), appName: APP, now: 3000 });
		expect(res.removed).toBe(true);
		expect(res.unseated).toBe(alice.pk);
		expect(await listReports(hs, H)).toEqual([]);
		const all = await listReports(hs, H, { includeSettled: true });
		expect(all[0]).toMatchObject({ status: 'blocked', resolvedBy: 'founder', resolvedAt: 3000, reporter: mallory.pk });
		expect(await hs.get(H, 'quests', 'q1')).toBeFalsy();
		await hs.close();
	}, 15_000);

	it('dismiss only closes the report; an unknown report throws', async () => {
		const hs = instance();
		const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP });
		await hs.put(H, 'quests', { id: 'q2', title: 'Fine' });
		const { report } = await reportContent(hs, { target: { holon: H, lens: 'quests', key: 'q2' }, reason: 'spam', reporter: 5 }, { seal: false, now: 1 });
		await new Promise((r) => setTimeout(r, 1100));
		const res = await resolveReport(hs, H, report.id, 'dismiss', { now: 2 });
		expect(res).toMatchObject({ removed: false, unseated: null, report: { status: 'dismissed' } });
		expect(await hs.get(H, 'quests', 'q2')).toBeTruthy();
		await expect(resolveReport(hs, H, 'nope', 'dismiss')).rejects.toThrow();
		await hs.close();
	}, 10_000);
});
