// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { bytesToHex } from '@noble/hashes/utils';
import { buildMemberDirectory, whyNotOffboard } from './members.js';
import { isOrganization, isSlug, organizationOf, orgModules, slugify, toggleableOverrides } from './organization.js';
import { grantableRoles, mayGrant, mayInOrg, mayInTeam, orgSeatForTeamRole, teamRank } from './rbac.js';
import { buildTeamTree, flattenTeamTree, reportingChain, reportsTo, teamDescendants, teamPath, teamsOf, wouldCreateCycle } from './teams.js';
import { mintClaim, verifyClaimProof } from 'holosphere/relay-access.js';
import {
  inviteEmail,
  inviteLink,
  inviteRelayTicket,
  inviteStatus,
  parseInviteLink,
  signRedemption,
  tokenPubkey,
  whyNotRedeemable,
} from './invites.js';
import type { Invite, RbacRole, Team } from './types.js';

const team = (id: string, parentId: string | null, lead: string | null = null, extra: Partial<Team> = {}): Team => ({
  id, name: id.toUpperCase(), kind: 'team', parentId, lead, createdAt: 1, ...extra,
});

describe('organization record', () => {
  it('slugs names and checks slugs', () => {
    expect(slugify('  Café Coop — Milano!  ')).toBe('cafe-coop-milano');
    expect(slugify('')).toBe('');
    expect(isSlug('cafe-coop')).toBe(true);
    expect(isSlug('-bad')).toBe(false);
    expect(isSlug('Bad')).toBe(false);
  });

  it('reads an organization only from a named record, with normalized defaults', () => {
    expect(organizationOf({})).toBeNull();
    expect(organizationOf({ organization: { name: '' } }, 'h')).toBeNull();
    expect(isOrganization({ name: 'community holon' })).toBe(false);
    const org = organizationOf({ organization: { name: ' Acme ', owner: 'ABC', settings: { defaultInviteRole: 'owner', inviteTtlDays: 500 } } }, 'holon_x');
    expect(org).toMatchObject({ id: 'holon_x', name: 'Acme', slug: 'acme', edition: 'org', plan: 'trial', owner: 'abc' });
    // An invite can never default to an owner seat; the TTL is clamped back to the default.
    expect(org!.settings).toEqual({ defaultInviteRole: 'member', inviteTtlDays: 14 });
  });

  it('lays modules out from the edition registry and the holon overrides', () => {
    const rows = orgModules({ features: { scoring: true, library: true, onchain: true, nonsense: true } });
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.scoring).toEqual({ id: 'scoring', enabled: true, toggleable: true });
    expect(by.library.enabled).toBe(true);
    // onchain is never toggleable in the org edition: the override does nothing.
    expect(by.onchain).toEqual({ id: 'onchain', enabled: false, toggleable: false });
    expect(by.tasks).toEqual({ id: 'tasks', enabled: true, toggleable: false });
    expect(toggleableOverrides({ scoring: false, onchain: true, tasks: false, x: true })).toEqual({ scoring: false });
  });
});

describe('rbac', () => {
  it('scopes team grants: stewards run every team, others only their seat', () => {
    expect(teamRank('admin', null)).toBe('admin');
    expect(teamRank('member', null)).toBeNull();
    expect(teamRank('member', 'manager')).toBe('manager');
    expect(teamRank('owner', 'manager')).toBe('owner');
    expect(mayInTeam('member', 'manager', 'team.members')).toBe(true);
    expect(mayInTeam('member', null, 'team.members')).toBe(false);
    expect(mayInTeam('admin', null, 'team.settings')).toBe(true);
  });

  it('denies unknown actions in an organization', () => {
    expect(mayInOrg('owner', 'something-new')).toBe(false);
    expect(mayInOrg('admin', 'org.invites')).toBe(true);
    expect(mayInOrg('manager', 'org.invites')).toBe(false);
    expect(mayInOrg('admin', 'org.billing')).toBe(false);
    expect(mayInOrg('viewer', 'read')).toBe(true);
    expect(mayInOrg(null, 'read')).toBe(false);
  });

  it('grants only what the fold would seat', () => {
    expect(grantableRoles('owner')).toEqual(['owner', 'admin', 'manager', 'member', 'guest', 'viewer']);
    expect(grantableRoles('admin')).toEqual(['admin', 'manager', 'member', 'guest', 'viewer']);
    expect(grantableRoles('manager')).toEqual(['member', 'guest', 'viewer']);
    expect(grantableRoles('member')).toEqual([]);
    expect(mayGrant('manager', 'manager')).toBe(false);
    expect((['manager', 'member', 'guest', 'viewer'] as RbacRole[]).map(orgSeatForTeamRole)).toEqual(['member', 'member', 'guest', 'viewer']);
  });
});

describe('team tree', () => {
  const teams = [team('ops', null, 'l1'), team('wh', 'ops', 'l2'), team('pick', 'wh'), team('sales', null), team('old', null, null, { archived: true })];

  it('builds the tree, reads paths, descendants and reporting lines', () => {
    const tree = buildTeamTree(teams);
    expect(tree.map((n) => n.team.id)).toEqual(['ops', 'sales']);
    expect(flattenTeamTree(tree).map((n) => [n.team.id, n.depth])).toEqual([['ops', 0], ['wh', 1], ['pick', 2], ['sales', 0]]);
    expect(buildTeamTree(teams, { includeArchived: true }).map((n) => n.team.id)).toContain('old');
    expect(teamPath(teams, 'pick').map((t) => t.id)).toEqual(['ops', 'wh', 'pick']);
    expect(teamDescendants(teams, 'ops').map((t) => t.id)).toEqual(['wh', 'pick']);
    expect(reportingChain(teams, 'pick')).toEqual(['l2', 'l1']);
    expect(reportsTo(teams, 'l2')).toEqual(['l1']);
    expect(reportsTo(teams, 'someone', ['pick', 'wh'])).toEqual(['l2']);
  });

  it('never loses a team to a cycle or a broken pointer', () => {
    const broken = [team('a', 'b'), team('b', 'a'), team('c', 'missing')];
    const ids = flattenTeamTree(buildTeamTree(broken)).map((n) => n.team.id).sort();
    expect(ids).toEqual(['a', 'b', 'c']);
    expect(wouldCreateCycle(teams, 'ops', 'pick')).toBe(true);
    expect(wouldCreateCycle(teams, 'ops', 'ops')).toBe(true);
    expect(wouldCreateCycle(teams, 'pick', 'sales')).toBe(false);
    expect(wouldCreateCycle(teams, 'pick', null)).toBe(false);
  });

  it('normalizes the settings map', () => {
    const out = teamsOf({ orgTeams: { t1: { name: 'Zeta', kind: 'weird', parentId: 't1', lead: 'ABC' }, t2: { name: '' }, t3: { name: 'Alpha', kind: 'department' } } });
    expect(out.map((t) => t.id)).toEqual(['t3', 't1']);
    expect(out[1]).toMatchObject({ kind: 'team', parentId: null, lead: 'abc' });
    expect(teamsOf({ orgTeams: [] })).toEqual([]);
  });
});

describe('member directory', () => {
  it('folds the organization log and every team log into one row per person', () => {
    const org = new Map<string, RbacRole>([['o', 'owner'], ['m', 'member'], ['a', 'admin']]);
    const teamSeats = new Map([
      ['t1', new Map<string, RbacRole>([['o', 'owner'], ['m', 'manager'], ['x', 'guest']])],
      ['t0', new Map<string, RbacRole>([['m', 'member']])],
    ]);
    const dir = buildMemberDirectory(org, teamSeats);
    expect(dir.map((r) => r.pubkey)).toEqual(['o', 'a', 'm', 'x']);
    expect(dir[0].teams).toEqual([]); // a steward's mirrored seat is not listed
    expect(dir[2].teams).toEqual([{ team: 't0', rank: 'member' }, { team: 't1', rank: 'manager' }]);
    expect(dir[3]).toEqual({ pubkey: 'x', rank: null, teams: [{ team: 't1', rank: 'guest' }] });
  });
});

describe('invite tokens', () => {
  const sk = generateSecretKey();
  const token = bytesToHex(sk);
  const invitee = getPublicKey(generateSecretKey());
  const invite: Invite = {
    id: 'inv_1', org: 'holon_org', email: 'a@b.co', role: 'member', team: null, invitePubkey: getPublicKey(sk),
    invitedBy: 'x', createdAt: 0, expiresAt: 1000, status: 'pending',
  };

  it('reads status with expiry', () => {
    expect(inviteStatus(invite, 999)).toBe('pending');
    expect(inviteStatus(invite, 1000)).toBe('expired');
    expect(inviteStatus({ ...invite, status: 'accepted' }, 5000)).toBe('accepted');
  });

  it('round-trips the link with the token in the fragment', () => {
    const link = inviteLink('https://app.example/', 'holon_org', 'inv_1', token);
    expect(link).toBe(`https://app.example/invite/holon_org/inv_1#token=${token}`);
    expect(parseInviteLink(link)).toEqual({ org: 'holon_org', inviteId: 'inv_1', token });
    expect(parseInviteLink('https://app.example/invite/holon_org/inv_1')).toBeNull();
    expect(tokenPubkey(token)).toBe(invite.invitePubkey);
    expect(tokenPubkey('zz')).toBeNull();
  });

  it('carries the tenant relay claim in the fragment too', () => {
    const claim = mintClaim({ relaySecretKey: generateSecretKey(), to: invite.invitePubkey });
    const link = inviteLink('https://app.example', 'holon_org', 'inv_1', token, claim);
    expect(link).toBe(`https://app.example/invite/holon_org/inv_1#token=${token}&claim=${claim}`);
    expect(parseInviteLink(link)).toEqual({ org: 'holon_org', inviteId: 'inv_1', token, claim });
    expect(inviteLink('https://app.example', 'holon_org', 'inv_1', token, null)).toBe(`https://app.example/invite/holon_org/inv_1#token=${token}`);
  });

  it('turns the token into the NIP-43 proof that lets the redeeming key use the claim', () => {
    const claim = mintClaim({ relaySecretKey: generateSecretKey(), to: invite.invitePubkey });
    const ticket = inviteRelayTicket(token, claim, invitee);
    expect(ticket.claim).toBe(claim);
    expect(verifyClaimProof(claim, invitee, ticket.proof!, invite.invitePubkey)).toBe(true);
    // Bound to that key: another key cannot reuse the proof.
    expect(verifyClaimProof(claim, getPublicKey(generateSecretKey()), ticket.proof!, invite.invitePubkey)).toBe(false);
    expect(() => inviteRelayTicket('zz', claim, invitee)).toThrow(/token/);
    expect(() => inviteRelayTicket(token, claim, 'nope')).toThrow(/key/);
  });

  it('accepts only a proof made with the token for that very key', () => {
    const proof = signRedemption(token, 'holon_org', 'inv_1', invitee);
    const r = { id: `inv_1:${invitee}`, inviteId: 'inv_1', pubkey: invitee, proof, at: 1 };
    expect(whyNotRedeemable(invite, r, 10)).toBeNull();
    const thief = getPublicKey(generateSecretKey());
    expect(whyNotRedeemable(invite, { ...r, id: `inv_1:${thief}`, pubkey: thief }, 10)).toMatch(/proof/);
    expect(whyNotRedeemable(invite, { ...r, id: 'inv_1:other' }, 10)).toMatch(/id/);
    expect(whyNotRedeemable(invite, r, 2000)).toMatch(/expired/);
    expect(whyNotRedeemable({ ...invite, status: 'revoked' }, r, 10)).toMatch(/revoked/);
    const forged = signRedemption(bytesToHex(generateSecretKey()), 'holon_org', 'inv_1', invitee);
    expect(whyNotRedeemable(invite, { ...r, proof: forged }, 10)).toMatch(/proof/);
    expect(whyNotRedeemable(null, r, 10)).toMatch(/no such/);
  });

  it('writes the email in plain text and escaped HTML', () => {
    const m = inviteEmail({ orgName: 'Acme <Coop>', link: 'https://x/invite/a/b#token=1', role: 'member', teamName: 'Ops', inviterName: 'Ada', message: 'Hi "you"', expiresAt: Date.UTC(2027, 0, 2) });
    expect(m.subject).toBe('Join Acme <Coop>');
    expect(m.text).toContain('Ada invited you to join Ops (Acme <Coop>) as member.');
    expect(m.text).toContain('2027-01-02');
    expect(m.html).toContain('Acme &lt;Coop&gt;');
    expect(m.html).toContain('Hi &quot;you&quot;');
  });
});

describe('whyNotOffboard (shared-tier signer offboarding)', () => {
  const seats = new Map<string, RbacRole>([['a'.repeat(64), 'admin'], ['b'.repeat(64), 'member'], ['c'.repeat(64), 'manager']]);
  const gone = 'd'.repeat(64);
  const joined = new Set([gone, 'b'.repeat(64)]);
  it('lets a steward offboard a key that joined and no longer holds a seat', () => {
    expect(whyNotOffboard(seats, 'a'.repeat(64), gone, joined)).toBeNull();
    expect(whyNotOffboard(seats, 'C'.repeat(64), gone, joined)).toBeNull();
  });
  it('refuses a plain member, a stranger, a still-seated target, self, and a key that never joined', () => {
    expect(whyNotOffboard(seats, 'b'.repeat(64), gone, joined)).toMatch(/Only an owner/);
    expect(whyNotOffboard(seats, 'e'.repeat(64), gone, joined)).toMatch(/Only an owner/);
    expect(whyNotOffboard(seats, 'a'.repeat(64), 'b'.repeat(64), joined)).toMatch(/still holds a seat/);
    expect(whyNotOffboard(seats, 'a'.repeat(64), 'a'.repeat(64), joined)).toMatch(/own key/);
    expect(whyNotOffboard(seats, 'a'.repeat(64), 'f'.repeat(64), joined)).toMatch(/never joined/);
  });
});
