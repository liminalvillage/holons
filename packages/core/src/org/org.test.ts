// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import type { HoloSphere } from 'holosphere';
import { verifyClaimProof } from 'holosphere/relay-access.js';
import { createHoloSphere } from '../holosphere/factory.js';
import { testKey } from '../protocol/testing.js';
import {
  acceptRedemptions,
  createInvite,
  createOrganization,
  createTeam,
  listInvites,
  listOrgMembers,
  myRank,
  orgModules,
  joinWithInvite,
  parseInviteLink,
  readOrganization,
  readRedemptions,
  readSettings,
  readTeams,
  redeemInvite,
  removeFromOrg,
  revokeInvite,
  seatsOf,
  setOrgModules,
  setOrgRole,
  setTeamRole,
  updateOrganization,
  updateTeam,
  type EmailMessage,
} from './index.js';

const owner = testKey();
const admin = testKey();
const lead = testKey();
const worker = testKey();
const stranger = testKey();

let hs: HoloSphere | null = null;
function instance() {
  hs = createHoloSphere({ appName: 'org-test', privateKey: bytesToHex(owner.sk), store: { adapter: 'memory' } });
  return hs;
}
// `_members` ops are stamped strictly after the log's last one (whole
// seconds) and count as of their time: a key switch waits for the clock to
// pass them, as a person on another device would.
const as = async (h: HoloSphere, k: { sk: Uint8Array }) => {
  vi.setSystemTime(Date.now() + 30_000);
  await h.login(bytesToHex(k.sk));
};
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.UTC(2026, 10, 1)); });
afterEach(async () => { await hs?.close(); hs = null; vi.useRealTimers(); });

describe('organizations', () => {
  it('founds an org-edition holon with its founder as owner', async () => {
    const h = instance();
    const org = await createOrganization(h, { name: 'Acme Coop', features: { scoring: true, onchain: true } });
    expect(org).toMatchObject({ name: 'Acme Coop', slug: 'acme-coop', edition: 'org', owner: owner.pk, plan: 'trial' });
    expect(await myRank(h, org.id)).toBe('owner');
    const settings = await readSettings(h, org.id);
    expect(settings.edition).toBe('org');
    expect(settings.features).toEqual({ scoring: true }); // onchain is not the org's to switch
    expect(orgModules(settings).find((m) => m.id === 'scoring')?.enabled).toBe(true);
    await expect(createOrganization(h, { name: 'x', slug: 'Bad Slug' })).rejects.toThrow(/slug/);
  });

  it('lets admins edit the record and modules, the owner alone the plan, members nothing', async () => {
    const h = instance();
    const org = await createOrganization(h, { name: 'Acme' });
    await setOrgRole(h, org.id, admin.pk, 'admin');
    await setOrgRole(h, org.id, worker.pk, 'member');

    await as(h, admin);
    expect((await updateOrganization(h, org.id, { name: 'Acme SCARL', inviteTtlDays: 7 })).name).toBe('Acme SCARL');
    await expect(updateOrganization(h, org.id, { plan: 'pro' })).rejects.toThrow(/role \(admin\)/);
    expect(await setOrgModules(h, org.id, { library: true })).toEqual({ library: true });
    await expect(setOrgModules(h, org.id, { onchain: true })).rejects.toThrow(/onchain/);
    // Nobody but the founder touches the founder's seat.
    await expect(setOrgRole(h, org.id, owner.pk, 'member')).rejects.toThrow(/founder/);

    await as(h, worker);
    await expect(updateOrganization(h, org.id, { name: 'Mine' })).rejects.toThrow(/role \(member\)/);
    await expect(setOrgModules(h, org.id, { library: false })).rejects.toThrow();

    await as(h, owner);
    expect((await updateOrganization(h, org.id, { plan: 'pro' })).plan).toBe('pro');
    const read = await readOrganization(h, org.id);
    expect(read).toMatchObject({ name: 'Acme SCARL', plan: 'pro', settings: { inviteTtlDays: 7 } });
  });
});

describe('teams', () => {
  it('creates a tree with stewards and leads seated, and scopes a manager to their team', async () => {
    const h = instance();
    const org = await createOrganization(h, { name: 'Acme' });
    await setOrgRole(h, org.id, admin.pk, 'admin');
    const ops = await createTeam(h, org.id, { name: 'Operations', kind: 'department', lead: lead.pk });
    const wh = await createTeam(h, org.id, { name: 'Warehouse', parentId: ops.id });
    expect((await seatsOf(h, ops.id)).get(admin.pk)).toBe('admin');
    expect((await seatsOf(h, ops.id)).get(lead.pk)).toBe('manager');
    expect((await seatsOf(h, org.id)).get(lead.pk)).toBe('member');
    await expect(createTeam(h, org.id, { name: 'X', parentId: 'nope' })).rejects.toThrow(/unknown parent/);
    await expect(updateTeam(h, org.id, ops.id, { parentId: wh.id })).rejects.toThrow(/below it/);

    // The lead manages Operations, not Warehouse.
    await as(h, lead);
    await setTeamRole(h, ops.id, worker.pk, 'member');
    expect((await seatsOf(h, ops.id)).get(worker.pk)).toBe('member');
    await expect(setTeamRole(h, ops.id, worker.pk, 'manager')).rejects.toThrow(/manager can only/);
    await expect(setTeamRole(h, wh.id, worker.pk, 'member')).rejects.toThrow();
    await expect(createTeam(h, org.id, { name: 'Rogue' })).rejects.toThrow(/role \(member\)/);

    // Promoting someone to admin seats them in every team; removing them unseats everywhere.
    await as(h, owner);
    await setOrgRole(h, org.id, worker.pk, 'admin');
    expect((await seatsOf(h, wh.id)).get(worker.pk)).toBe('admin');
    expect(await removeFromOrg(h, org.id, worker.pk)).toEqual([]);
    expect((await seatsOf(h, org.id)).has(worker.pk)).toBe(false);
    expect((await seatsOf(h, ops.id)).has(worker.pk)).toBe(false);

    const dir = await listOrgMembers(h, org.id);
    expect(dir.find((m) => m.pubkey === lead.pk)).toEqual({ pubkey: lead.pk, rank: 'member', teams: [{ team: ops.id, rank: 'manager' }] });
    expect((await readTeams(h, org.id)).map((t) => t.name)).toEqual(['Operations', 'Warehouse']);
  });
});

describe('invites', () => {
  it('mails a pending seat, the invitee redeems it, a steward seats the key', async () => {
    const h = instance();
    const org = await createOrganization(h, { name: 'Acme' });
    const sent: EmailMessage[] = [];
    const transport = { send: async (m: EmailMessage) => { sent.push(m); } };
    const created = await createInvite(h, org.id, { email: ' New@Example.COM ', role: 'admin', transport, baseUrl: 'https://app.example', now: () => 1_000 });
    expect(created.emailed).toBe(true);
    expect(sent[0].to).toBe('new@example.com');
    expect(sent[0].text).toContain(created.link!);
    expect(created.invite).toMatchObject({ role: 'admin', team: null, status: 'pending', expiresAt: 1_000 + 14 * 86_400_000 });
    expect(JSON.stringify(created.invite)).not.toContain(created.token);

    const parsed = parseInviteLink(created.link!)!;
    await as(h, stranger);
    await expect(redeemInvite(h, { ...parsed, token: bytesToHex(testKey().sk), now: () => 2_000 })).rejects.toThrow(/not for that invite/);
    await redeemInvite(h, { ...parsed, name: 'Newbie', now: () => 2_000 });
    // A stranger cannot seat itself.
    expect((await acceptRedemptions(h, org.id, () => 3_000)).accepted).toEqual([]);
    expect((await seatsOf(h, org.id)).has(stranger.pk)).toBe(false);

    await as(h, owner);
    const res = await acceptRedemptions(h, org.id, () => 3_000);
    expect(res.accepted.map((i) => i.acceptedBy)).toEqual([stranger.pk]);
    expect((await seatsOf(h, org.id)).get(stranger.pk)).toBe('admin');
    expect((await listInvites(h, org.id, 3_000))[0].state).toBe('accepted');
    // Running again changes nothing.
    expect((await acceptRedemptions(h, org.id, () => 4_000)).accepted).toEqual([]);
  });

  it('a member cannot squat a redemption id to block the invitee', async () => {
    const h = instance();
    const org = await createOrganization(h, { name: 'Acme' });
    await setOrgRole(h, org.id, worker.pk, 'member');
    const created = await createInvite(h, org.id, { email: 'new@example.com', role: 'member', baseUrl: 'https://app.example', now: () => 1_000 });
    const parsed = parseInviteLink(created.link!)!;
    await as(h, stranger);
    await redeemInvite(h, { ...parsed, now: () => 2_000 });
    // A seated member writes a bogus redemption under the invitee's id, dated first.
    await as(h, worker);
    await h.put(org.id, 'inviteredemptions', { id: `${parsed.inviteId}:${stranger.pk}`, inviteId: parsed.inviteId, pubkey: stranger.pk, proof: '00'.repeat(64), at: 0 });
    await as(h, owner);
    const res = await acceptRedemptions(h, org.id, () => 3_000);
    expect(res.accepted.map((i) => i.acceptedBy)).toEqual([stranger.pk]);
  });

  it('rides a NIP-43 relay claim: minted for the invite key, joined with the token proof before redeeming', async () => {
    const h = instance();
    const org = await createOrganization(h, { name: 'Acme' });
    // A local-only instance has no tenant relay: no claim, the link is as before.
    const plain = await createInvite(h, org.id, { email: 'p@b.co', baseUrl: 'https://app.example' });
    expect(plain.claim).toBeNull();
    expect(plain.link).not.toContain('claim=');

    // On a tenant relay the relay mints a claim targeted at the invite key.
    const ask = vi.spyOn(h, 'requestRelayClaim').mockResolvedValue({ relay: 'wss://relay.acme.example', claim: 'h43.1.claim' });
    const created = await createInvite(h, org.id, { email: 'n@b.co', baseUrl: 'https://app.example' });
    expect(ask).toHaveBeenCalledWith({ to: created.invite.invitePubkey });
    expect(created.claim).toBe('h43.1.claim');
    const parsed = parseInviteLink(created.link!)!;
    expect(parsed.claim).toBe('h43.1.claim');

    await as(h, stranger);
    const joins = vi.spyOn(h, 'joinRelays').mockResolvedValue([{ relay: 'wss://relay.acme.example', ok: false, message: 'restricted: that invite code is expired.' }]);
    await expect(redeemInvite(h, parsed)).rejects.toThrow(/relay refused the invite.*expired/);
    const ticket = joins.mock.calls[0][0];
    expect(ticket.claim).toBe('h43.1.claim');
    expect(verifyClaimProof('h43.1.claim', stranger.pk, ticket.proof!, created.invite.invitePubkey)).toBe(true);

    joins.mockResolvedValue([{ relay: 'wss://relay.acme.example', ok: true, message: 'info: welcome' }]);
    expect(await joinWithInvite(h, { token: parsed.token, claim: parsed.claim })).toEqual([{ relay: 'wss://relay.acme.example', ok: true, message: 'info: welcome' }]);
    expect(await joinWithInvite(h, { token: parsed.token })).toEqual([]);
    await redeemInvite(h, parsed);
    expect((await readRedemptions(h, org.id)).map((r) => r.pubkey)).toContain(stranger.pk);
  });

  it('lets a team manager invite into their team only, and leaves the org seat to a steward', async () => {
    const h = instance();
    const org = await createOrganization(h, { name: 'Acme' });
    const ops = await createTeam(h, org.id, { name: 'Ops', lead: lead.pk });

    await as(h, lead);
    await expect(createInvite(h, org.id, { email: 'a@b.co' })).rejects.toThrow(/cannot invite to the organization/);
    await expect(createInvite(h, org.id, { email: 'a@b.co', team: ops.id, role: 'manager' })).rejects.toThrow(/cannot offer a manager/);
    const { invite, token } = await createInvite(h, org.id, { email: 'w@b.co', team: ops.id, role: 'member', now: () => 0 });
    const gone = await createInvite(h, org.id, { email: 'x@b.co', team: ops.id, now: () => 0 });
    expect((await revokeInvite(h, org.id, gone.invite.id)).status).toBe('revoked');

    await as(h, worker);
    await redeemInvite(h, { org: org.id, inviteId: invite.id, token, now: () => 10 });
    await expect(redeemInvite(h, { org: org.id, inviteId: gone.invite.id, token: gone.token, now: () => 10 })).rejects.toThrow(/revoked/);

    // The lead can seat the worker in the team, but not in the organization.
    await as(h, lead);
    const first = await acceptRedemptions(h, org.id, () => 20);
    expect(first.accepted).toEqual([]);
    expect(first.waiting[0]).toMatchObject({ inviteId: invite.id, pubkey: worker.pk });
    expect((await seatsOf(h, ops.id)).get(worker.pk)).toBe('member');

    await as(h, owner);
    const second = await acceptRedemptions(h, org.id, () => 30);
    expect(second.accepted.map((i) => i.id)).toEqual([invite.id]);
    expect((await seatsOf(h, org.id)).get(worker.pk)).toBe('member');
  });

  it('refuses an expired invite', async () => {
    const h = instance();
    const org = await createOrganization(h, { name: 'Acme' });
    const { invite, token } = await createInvite(h, org.id, { email: 'a@b.co', now: () => 0 });
    await as(h, worker);
    await expect(redeemInvite(h, { org: org.id, inviteId: invite.id, token, now: () => invite.expiresAt })).rejects.toThrow(/expired/);
  });
});
