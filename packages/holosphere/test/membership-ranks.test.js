// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * RBAC ranks on the `_members` wire (capabilities.js ROLES).
 *
 *  - The table: the role ladder, wire roles, business deny-by-default.
 *  - The fold: an op carries the coarse role every reader folds plus a finer
 *    `rank`; owners are protected from admins; a manager may only touch
 *    member / guest / viewer seats; a community log reads exactly as before.
 */
import { buildEvent, generateSecretKey, getPublicKey } from '../nostr-events.js';
import { buildTimeline } from '../signing.js';
import HoloSphere from '../holosphere.js';
import { CAPABILITIES, ROLES, isRole, requiredRole, roleAtLeast, roleSatisfies, strongerRole, wireRole } from '../capabilities.js';

const HOLON = 'holon_rankstestaaaaa';
const T0 = 1700000000;

const key = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
const op = (sk, item, at) => buildEvent({ holon: HOLON, lens: '_members', item: { id: `${item.op}:${item.pubkey ?? 'g'}:${at}`, ...item }, sk, created_at: at });

describe('capabilities: the role ladder', () => {
  test('ranks, wire roles and strength', () => {
    expect(ROLES).toEqual(['owner', 'admin', 'manager', 'member', 'guest', 'viewer']);
    expect(wireRole('owner')).toBe('admin');
    expect(wireRole('admin')).toBe('admin');
    expect(wireRole('manager')).toBe('member');
    expect(wireRole('viewer')).toBe('member');
    expect(wireRole('root')).toBeNull();
    expect(isRole('guest')).toBe(true);
    expect(isRole('constructor')).toBe(false);
    expect(roleAtLeast('owner', 'admin')).toBe(true);
    expect(roleAtLeast('manager', 'admin')).toBe(false);
    expect(strongerRole('guest', 'manager')).toBe('manager');
    expect(strongerRole(null, 'viewer')).toBe('viewer');
  });

  test('community defaults are unchanged', () => {
    for (const action of Object.keys(CAPABILITIES)) {
      if (CAPABILITIES[action] === 'owner') continue; // org-only actions
      expect(roleSatisfies('admin', action)).toBe(true);
    }
    expect(roleSatisfies('member', 'content')).toBe(true);
    expect(roleSatisfies('member', 'members')).toBe(false);
    expect(requiredRole('never-heard-of-it')).toBe('admin');
    expect(roleSatisfies('admin', 'never-heard-of-it')).toBe(true);
    expect(roleSatisfies('member', 'never-heard-of-it')).toBe(false);
  });

  test('the ladder, and business deny-by-default', () => {
    expect(roleSatisfies('viewer', 'read')).toBe(true);
    expect(roleSatisfies('viewer', 'content.comment')).toBe(false);
    expect(roleSatisfies('guest', 'content.comment')).toBe(true);
    expect(roleSatisfies('guest', 'content')).toBe(false);
    expect(roleSatisfies('manager', 'team.members')).toBe(true);
    expect(roleSatisfies('manager', 'org.teams')).toBe(false);
    expect(roleSatisfies('admin', 'org.billing')).toBe(false);
    expect(roleSatisfies('owner', 'org.billing')).toBe(true);
    expect(requiredRole('never-heard-of-it', { edition: 'org' })).toBeNull();
    expect(roleSatisfies('owner', 'never-heard-of-it', { edition: 'org' })).toBe(false);
    expect(roleSatisfies('owner', 'toString', { edition: 'org' })).toBe(false);
  });
});

describe('the fold: ranks', () => {
  const owner = key(), admin = key(), manager = key(), alice = key(), bob = key(), co = key();

  test('a community log folds exactly as before, ranks = roles', () => {
    const tl = buildTimeline([
      op(owner.sk, { op: 'genesis' }, T0),
      op(owner.sk, { op: 'add', pubkey: admin.pk, role: 'admin' }, T0 + 1),
      op(admin.sk, { op: 'add', pubkey: alice.pk, role: 'member' }, T0 + 2),
      op(admin.sk, { op: 'remove', pubkey: owner.pk }, T0 + 3), // nobody removes the founder but the founder
    ]);
    expect(tl.roleAt(alice.pk, T0 + 5)).toBe('member');
    expect(tl.rankAt(alice.pk, T0 + 5)).toBe('member');
    expect(tl.rankAt(admin.pk, T0 + 5)).toBe('admin');
    expect(tl.roleAt(owner.pk, T0 + 5)).toBe('admin');
    expect(tl.rankAt(owner.pk, T0 + 5)).toBe('owner');
    expect([...tl.currentMembers().keys()].sort()).toEqual([owner.pk, admin.pk, alice.pk].sort());
  });

  test('ranks ride on the coarse role; inconsistent ranks fall back to it', () => {
    const tl = buildTimeline([
      op(owner.sk, { op: 'genesis' }, T0),
      op(owner.sk, { op: 'add', pubkey: manager.pk, role: 'member', rank: 'manager' }, T0 + 1),
      op(owner.sk, { op: 'add', pubkey: alice.pk, role: 'member', rank: 'owner' }, T0 + 2), // inconsistent
      op(owner.sk, { op: 'add', pubkey: bob.pk, role: 'member', rank: 'viewer' }, T0 + 3),
    ]);
    expect(tl.rankAt(manager.pk, T0 + 9)).toBe('manager');
    expect(tl.roleAt(manager.pk, T0 + 9)).toBe('member');
    expect(tl.rankAt(alice.pk, T0 + 9)).toBe('member');
    expect(tl.rankAt(bob.pk, T0 + 9)).toBe('viewer');
    expect(tl.isAuthorizedAt(bob.pk, T0 + 9)).toBe(true);
    expect(tl.currentRanks().get(bob.pk)).toBe('viewer');
  });

  test('an admin cannot seat or unseat an owner; an owner can', () => {
    const tl = buildTimeline([
      op(owner.sk, { op: 'genesis' }, T0),
      op(owner.sk, { op: 'add', pubkey: admin.pk, role: 'admin' }, T0 + 1),
      op(owner.sk, { op: 'add', pubkey: co.pk, role: 'admin', rank: 'owner' }, T0 + 2),
      op(admin.sk, { op: 'remove', pubkey: co.pk }, T0 + 3),           // ignored
      op(admin.sk, { op: 'add', pubkey: alice.pk, role: 'admin', rank: 'owner' }, T0 + 4), // ignored
      op(co.sk, { op: 'remove', pubkey: admin.pk }, T0 + 5),            // a co-owner may
    ]);
    expect(tl.rankAt(co.pk, T0 + 9)).toBe('owner');
    expect(tl.rankAt(alice.pk, T0 + 9)).toBeNull();
    expect(tl.rankAt(admin.pk, T0 + 4)).toBe('admin');
    expect(tl.rankAt(admin.pk, T0 + 9)).toBeNull();
  });

  test('a manager seats only member / guest / viewer and touches nothing stronger', () => {
    const tl = buildTimeline([
      op(owner.sk, { op: 'genesis' }, T0),
      op(owner.sk, { op: 'add', pubkey: manager.pk, role: 'member', rank: 'manager' }, T0 + 1),
      op(owner.sk, { op: 'add', pubkey: admin.pk, role: 'admin' }, T0 + 1),
      op(manager.sk, { op: 'add', pubkey: alice.pk, role: 'member', rank: 'guest' }, T0 + 2),
      op(manager.sk, { op: 'add', pubkey: bob.pk, role: 'admin' }, T0 + 3),        // ignored
      op(manager.sk, { op: 'add', pubkey: co.pk, role: 'member', rank: 'manager' }, T0 + 3), // ignored
      op(manager.sk, { op: 'remove', pubkey: admin.pk }, T0 + 4),                   // ignored
      op(manager.sk, { op: 'remove', pubkey: owner.pk }, T0 + 4),                   // ignored
      op(manager.sk, { op: 'add', pubkey: alice.pk, role: 'member' }, T0 + 5),      // guest → member
    ]);
    expect(tl.rankAt(alice.pk, T0 + 2)).toBe('guest');
    expect(tl.rankAt(alice.pk, T0 + 9)).toBe('member');
    expect(tl.rankAt(bob.pk, T0 + 9)).toBeNull();
    expect(tl.rankAt(co.pk, T0 + 9)).toBeNull();
    expect(tl.rankAt(admin.pk, T0 + 9)).toBe('admin');
  });

  test('the genesis key speaks as an owner at every instant, whatever an admin wrote about it', () => {
    const tl = buildTimeline([
      op(owner.sk, { op: 'genesis' }, T0),
      op(owner.sk, { op: 'add', pubkey: admin.pk, role: 'admin' }, T0 + 1),
      op(admin.sk, { op: 'remove', pubkey: owner.pk }, T0 + 2),                     // cannot silence the founder
      op(admin.sk, { op: 'add', pubkey: owner.pk, role: 'member' }, T0 + 3),        // nor demote it
      op(owner.sk, { op: 'remove', pubkey: admin.pk }, T0 + 4),                     // the founder's removal counts
      op(admin.sk, { op: 'add', pubkey: bob.pk, role: 'admin' }, T0 + 5),           // so this one does not
      op(owner.sk, { op: 'add', pubkey: alice.pk, role: 'member' }, T0 + 6),        // and the founder still seats
    ]);
    expect(tl.rankAt(owner.pk, T0 + 9)).toBe('owner');
    expect(tl.rankAt(admin.pk, T0 + 3)).toBe('admin');
    expect(tl.rankAt(admin.pk, T0 + 9)).toBeNull();
    expect(tl.rankAt(bob.pk, T0 + 9)).toBeNull();
    expect(tl.rankAt(alice.pk, T0 + 9)).toBe('member');
    expect(tl.isAuthorizedAt(bob.pk, T0 + 9)).toBe(false);
  });

  test('a member mutates nothing', () => {
    const tl = buildTimeline([
      op(owner.sk, { op: 'genesis' }, T0),
      op(owner.sk, { op: 'add', pubkey: alice.pk, role: 'member' }, T0 + 1),
      op(alice.sk, { op: 'add', pubkey: bob.pk, role: 'member', rank: 'viewer' }, T0 + 2),
    ]);
    expect(tl.rankAt(bob.pk, T0 + 9)).toBeNull();
  });
});

describe('addMember writes the coarse role plus the rank', () => {
  test('getMembers stays coarse; getMemberRanks is fine', async () => {
    const owner = key(), viewer = key(), manager = key();
    const s = new HoloSphere({ appName: 'ranks-test', privateKey: owner.sk, store: { adapter: 'memory' } });
    await s.ready();
    await s.foundHolon(HOLON, { at: T0 });
    await s.addMember(HOLON, viewer.pk, 'viewer', { at: T0 + 1 });
    await s.addMember(HOLON, manager.pk, 'manager', { at: T0 + 1 });
    const members = await s.getMembers(HOLON);
    expect(members.get(viewer.pk)).toBe('member');
    expect(members.get(manager.pk)).toBe('member');
    const ranks = await s.getMemberRanks(HOLON);
    expect(ranks.get(viewer.pk)).toBe('viewer');
    expect(ranks.get(manager.pk)).toBe('manager');
    expect(ranks.get(owner.pk)).toBe('owner');
    await s.close();
  });
});
