// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { finalizeEvent } from 'nostr-tools/pure';
import type { HoloSphere } from 'holosphere';
import { createHoloSphere } from '../holosphere/factory.js';
import { testKey } from '../protocol/testing.js';
import { keyRotationTemplate } from '../auth/signer.js';
import { createOrganization, reseatRotatedKey, reseatRotatedKeyEverywhere, seatsOf, setOrgRole } from './index.js';

const owner = testKey();
const oldKey = testKey();
const newKey = testKey();

let hs: HoloSphere | null = null;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 10, 1));
});
afterEach(async () => {
  await hs?.close();
  hs = null;
  vi.useRealTimers();
});

describe('reseatRotatedKey', () => {
  it('moves the old seat (with its rank) to the successor', async () => {
    hs = createHoloSphere({ appName: 'rot-test', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' } });
    const org = await createOrganization(hs, { name: 'Acme' });
    await setOrgRole(hs, org.id, oldKey.pk, 'manager');
    vi.setSystemTime(Date.now() + 30_000);
    const proof = finalizeEvent(keyRotationTemplate({ newPubkey: newKey.pk }), oldKey.sk);

    const r = await reseatRotatedKey(hs, org.id, proof);
    expect(r).toMatchObject({ moved: true, rank: 'manager', from: oldKey.pk, to: newKey.pk });
    vi.setSystemTime(Date.now() + 30_000);
    const seats = await seatsOf(hs, org.id);
    expect(seats.get(newKey.pk)).toBe('manager');
    expect(seats.has(oldKey.pk)).toBe(false);

    // Nothing left to move; a bad proof throws; the batch form reports per holon.
    expect(await reseatRotatedKey(hs, org.id, proof)).toMatchObject({ moved: false });
    await expect(reseatRotatedKey(hs, org.id, { ...proof, sig: '00'.repeat(64) })).rejects.toThrow(/proof/);
    const all = await reseatRotatedKeyEverywhere(hs, [org.id], { ...proof, content: 'x' });
    expect(all[0]).toMatchObject({ holon: org.id, moved: false });
  });

  it('keeps a founder as anchor and seats the successor as owner', async () => {
    hs = createHoloSphere({ appName: 'rot-test-2', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' } });
    const org = await createOrganization(hs, { name: 'Acme' });
    vi.setSystemTime(Date.now() + 30_000);
    const proof = finalizeEvent(keyRotationTemplate({ newPubkey: newKey.pk }), owner.sk);
    expect(await reseatRotatedKey(hs, org.id, proof)).toMatchObject({ moved: true, rank: 'owner' });
    vi.setSystemTime(Date.now() + 30_000);
    const seats = await seatsOf(hs, org.id);
    expect(seats.get(newKey.pk)).toBe('owner');
    expect(seats.get(owner.pk)).toBe('owner');
  });
});
