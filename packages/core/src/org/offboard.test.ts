// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// Shared-tier offboarding suspends a key at the tenant signer for the whole
// deployment. A steward of ANY organization — one they just founded
// themselves — must not be able to suspend a key that never joined it: an
// `add` op needs no consent from the key it seats, so "was seated, is not
// any more" alone is something an attacker can stage for any victim.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import type { HoloSphere } from 'holosphere';
import { createHoloSphere } from '../holosphere/factory.js';
import { testKey } from '../protocol/testing.js';
import {
  acceptRedemptions,
  createInvite,
  createOrganization,
  joinedKeysOf,
  parseInviteLink,
  redeemInvite,
  seatsOf,
  setOrgRole,
  whyNotOffboard,
} from './index.js';
import { unseatKey } from './seats.js';

const owner = testKey();
const invitee = testKey();
const victim = testKey();

let hs: HoloSphere | null = null;
const as = async (h: HoloSphere, k: { sk: Uint8Array }) => {
  vi.setSystemTime(Date.now() + 30_000);
  await h.login(bytesToHex(k.sk));
};
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.UTC(2026, 10, 1)); });
afterEach(async () => { await hs?.close(); hs = null; vi.useRealTimers(); });

describe('offboarding names only keys that joined the organization', () => {
  it('a staged seat (added and removed without the key ever signing) is not offboardable', async () => {
    const h = (hs = createHoloSphere({ appName: 'offboard-test', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' } }));
    const org = await createOrganization(h, { name: 'Mine' });
    // The attacker seats the victim and removes it again: no consent needed.
    await setOrgRole(h, org.id, victim.pk, 'member');
    vi.setSystemTime(Date.now() + 5_000);
    await unseatKey(h, org.id, victim.pk);
    const seats = await seatsOf(h, org.id);
    expect(seats.has(victim.pk)).toBe(false);
    const joined = await joinedKeysOf(h, org.id);
    expect(joined.has(victim.pk)).toBe(false);
    expect(whyNotOffboard(seats, owner.pk, victim.pk, joined)).toMatch(/never joined/);
    // A key that was never seated at all is refused the same way.
    expect(whyNotOffboard(seats, owner.pk, testKey().pk, joined)).toMatch(/never joined/);
  });

  it('a key that redeemed an invite, was seated and then removed is offboardable', async () => {
    const h = (hs = createHoloSphere({ appName: 'offboard-test', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' } }));
    const org = await createOrganization(h, { name: 'Acme' });
    const created = await createInvite(h, org.id, { email: 'new@example.com', role: 'member', baseUrl: 'https://app.example', now: () => Date.now() });
    const parsed = parseInviteLink(created.link!)!;
    await as(h, invitee);
    await redeemInvite(h, parsed);
    await as(h, owner);
    expect((await acceptRedemptions(h, org.id)).accepted.map((i) => i.acceptedBy)).toEqual([invitee.pk]);
    vi.setSystemTime(Date.now() + 5_000);
    await unseatKey(h, org.id, invitee.pk);
    const seats = await seatsOf(h, org.id);
    const joined = await joinedKeysOf(h, org.id);
    expect(joined.has(invitee.pk)).toBe(true);
    expect(whyNotOffboard(seats, owner.pk, invitee.pk, joined)).toBeNull();
  });
});
