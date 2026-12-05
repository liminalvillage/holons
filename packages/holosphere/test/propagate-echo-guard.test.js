// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The propagation echo guard swallows an ECHO — the same thing, sent the same
 * way, again within a few seconds (mutual federation bouncing an item back) —
 * and nothing else. A second edit, a different set of targets, or a
 * re-publication after a retraction is a propagation of its own: dropping
 * those left a partner holding the first version for good.
 */
import { jest } from '@jest/globals';
import { testSphere, cleanupTestEnv } from './helpers/testenv.js';

jest.setTimeout(60000);

const lens = 'notes';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const deduped = (r) => (r?.messages || []).some((m) => /deduped/.test(String(m)));

describe('propagate: the echo guard drops echoes only', () => {
    let hs;
    let n = 0;
    const names = () => { n++; const t = `${Date.now()}_${n}`; return { source: `echo_${t}_src`, b: `echo_${t}_b`, c: `echo_${t}_c` }; };

    afterAll(cleanupTestEnv, 30000);
    beforeEach(async () => { hs = await testSphere('test-propagate-echo-guard'); });
    afterEach(async () => { if (hs) await hs.close(); }, 30000);

    async function link(source, ...targets) {
        for (const t of targets) await hs.federate(source, t, null, null, true, { inbound: [], outbound: [lens] });
        await wait(300);
    }
    const copies = { useHolograms: false, propagateToParents: false };

    test('the same payload sent the same way again within the window is an echo', async () => {
        const { source, b } = names();
        await link(source, b);
        const item = { id: 'n1', text: 'one' };
        const first = await hs.propagate(source, lens, item, copies);
        expect(deduped(first)).toBe(false);
        expect(first.success).toBeGreaterThan(0);
        const again = await hs.propagate(source, lens, { ...item }, copies);
        expect(deduped(again)).toBe(true);
        // Store bookkeeping on the payload is not a change.
        const stamped = await hs.propagate(source, lens, { ...item, _clock: { text: 5 }, _federation: { origin: 'x' } }, copies);
        expect(deduped(stamped)).toBe(true);
    });

    test('a second edit within the window reaches the partner', async () => {
        const { source, b } = names();
        await link(source, b);
        await hs.propagate(source, lens, { id: 'n1', text: 'first' }, copies);
        const second = await hs.propagate(source, lens, { id: 'n1', text: 'second' }, copies);
        expect(deduped(second)).toBe(false);
        expect((await hs.get(b, lens, 'n1')).text).toBe('second');
    });

    test('sending the same item to other targets, or another way, is not an echo', async () => {
        const { source, b, c } = names();
        await link(source, b, c);
        const item = { id: 'n1', text: 'one' };
        await hs.propagate(source, lens, item, { ...copies, targetSpaces: [b] });
        const other = await hs.propagate(source, lens, item, { ...copies, targetSpaces: [c] });
        expect(deduped(other)).toBe(false);
        expect((await hs.get(c, lens, 'n1'))?.text).toBe('one');
        const asPointer = await hs.propagate(source, lens, item, { useHolograms: true, propagateToParents: false, targetSpaces: [b] });
        expect(deduped(asPointer)).toBe(false);
    });

    test('a retraction ends the window: publishing again is not an echo', async () => {
        const { source, b } = names();
        await link(source, b);
        const item = { id: 'n1', text: 'one' };
        await hs.propagate(source, lens, item, copies);
        await hs.propagateDeletion(source, lens, 'n1');
        const again = await hs.propagate(source, lens, item, copies);
        expect(deduped(again)).toBe(false);
    });
});
