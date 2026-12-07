// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import type { HoloSphere } from 'holosphere';
import { createHoloSphere } from '../holosphere/factory.js';
import { getFederationSnapshot } from '../federation/snapshot.js';
import { testKey } from '../protocol/testing.js';
import { resolveTenant } from '../tenant/profile.js';
import {
  DIVISION_LENSES,
  createDivision,
  createOrganization,
  divisionsAvailable,
  myRank,
  organizationPath,
  readDivisions,
  readOrganization,
  readParentOrganization,
  readSettings,
  seatsOf,
  setOrgModules,
  setOrgRole,
} from './index.js';

const owner = testKey();
const admin = testKey();
const head = testKey();
const worker = testKey();
const stranger = testKey();

let hs: HoloSphere | null = null;
function instance() {
  hs = createHoloSphere({ appName: 'division-test', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' } });
  return hs;
}
// `_members` ops count as of their time: a key switch waits for the clock
// to pass them (see org.test.ts).
const as = async (h: HoloSphere, k: { sk: Uint8Array }) => {
  vi.setSystemTime(Date.now() + 30_000);
  await h.login(bytesToHex(k.sk));
};
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.UTC(2026, 11, 1)); });
afterEach(async () => { await hs?.close(); hs = null; vi.useRealTimers(); });

describe('divisions', () => {
  it('creates a linked organization that runs itself and reaches its parent', async () => {
    const h = instance();
    const acme = await createOrganization(h, { name: 'Acme' });
    await setOrgRole(h, acme.id, admin.pk, 'admin');
    await setOrgRole(h, acme.id, worker.pk, 'member');
    await setOrgModules(h, acme.id, { library: true });

    await as(h, admin);
    const emea = await createDivision(h, acme.id, { name: 'Acme EMEA', lead: head.pk });
    expect(emea).toMatchObject({ name: 'Acme EMEA', slug: 'acme-emea', edition: 'org', parentId: acme.id, owner: admin.pk });

    // Its own people: the founder owns it, the parent's stewards keep their rank, the head runs it.
    const seats = await seatsOf(h, emea.id);
    expect(seats.get(admin.pk)).toBe('owner');
    expect(seats.get(owner.pk)).toBe('owner');
    expect(seats.get(head.pk)).toBe('admin');
    expect(seats.has(worker.pk)).toBe(false);
    // The head is one of the parent's people too.
    expect((await seatsOf(h, acme.id)).get(head.pk)).toBe('member');
    // It starts with the parent's modules.
    expect((await readSettings(h, emea.id)).features).toEqual({ library: true });

    // Both halves of the federation link, with the division lenses.
    const up = await getFederationSnapshot(h, acme.id);
    expect(up.lensConfig[emea.id]).toMatchObject({ inbound: [...DIVISION_LENSES.inbound], outbound: [...DIVISION_LENSES.outbound] });
    const down = await getFederationSnapshot(h, emea.id);
    expect(down.lensConfig[acme.id]).toMatchObject({ inbound: [...DIVISION_LENSES.outbound], outbound: [...DIVISION_LENSES.inbound] });

    expect(await readDivisions(h, acme.id)).toEqual([{ id: emea.id, name: 'Acme EMEA', slug: 'acme-emea', createdAt: expect.any(Number) }]);
    expect((await readParentOrganization(h, emea.id))?.id).toBe(acme.id);

    // A division of a division: the path reads from the top down.
    const milan = await createDivision(h, emea.id, { name: 'Milan office' });
    expect((await organizationPath(h, milan.id)).map((o) => o.name)).toEqual(['Acme', 'Acme EMEA']);
    expect(await organizationPath(h, acme.id)).toEqual([]);
    expect((await readDivisions(h, emea.id)).map((d) => d.name)).toEqual(['Milan office']);
    expect((await readDivisions(h, acme.id)).map((d) => d.name)).toEqual(['Acme EMEA']);
  });

  it('needs an admin of the parent, and a parent that is an organization', async () => {
    const h = instance();
    const acme = await createOrganization(h, { name: 'Acme' });
    await setOrgRole(h, acme.id, worker.pk, 'member');
    await as(h, worker);
    expect(await myRank(h, acme.id)).toBe('member');
    await expect(createDivision(h, acme.id, { name: 'Shadow' })).rejects.toThrow(/role \(member\)/);
    await expect(createDivision(h, 'not-an-org', { name: 'X' })).rejects.toThrow(/not an organization/);
    await as(h, owner);
    await expect(createDivision(h, acme.id, { name: '  ' })).rejects.toThrow(/name/);
    await expect(createDivision(h, acme.id, { name: 'X', lead: 'nope' })).rejects.toThrow(/lead/);
  });

  it('refuses before writing anything when the deployment keeps federation off', async () => {
    const tenant = (publish?: string) =>
      resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLOSPHERE_RELAYS: 'wss://relay.acme.example', HOLONS_PUBLISH: publish } });
    hs = createHoloSphere({ appName: 'division-test', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' }, relays: [], tenant: tenant() });
    expect(divisionsAvailable(hs)).toBe(false);
    const acme = await createOrganization(hs, { name: 'Acme' });
    const founded = vi.spyOn(hs, 'addMember');
    await expect(createDivision(hs, acme.id, { name: 'Acme EMEA' })).rejects.toThrow(/divisions are off/);
    expect(founded).not.toHaveBeenCalled();
    await hs.close();
    hs = createHoloSphere({ appName: 'division-test', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' }, relays: [], tenant: tenant('federation') });
    expect(divisionsAvailable(hs)).toBe(true);
  });

  it('ignores an organization that only claims a parent', async () => {
    const h = instance();
    const acme = await createOrganization(h, { name: 'Acme' });
    await as(h, stranger);
    const claim = await createOrganization(h, { name: 'Not Acme', parentId: acme.id });
    expect((await readOrganization(h, claim.id))?.parentId).toBe(acme.id);
    expect(await readParentOrganization(h, claim.id)).toBeNull();
    expect(await organizationPath(h, claim.id)).toEqual([]);
    expect(await readDivisions(h, acme.id)).toEqual([]);
  });
});
