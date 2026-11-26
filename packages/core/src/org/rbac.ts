// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Who may do what in an organization, and in each of its teams.
 *
 * One rule, read from two signed logs: a key's rank in a TEAM is the
 * stronger of its own seat in that team's log and its organization seat when
 * that is owner or admin (organization stewards run every team — `createTeam`
 * and `syncTeamStewards` seat them there, so the wire agrees). A member of
 * the organization who sits in no team holds nothing in that team: team
 * grants are scoped, a manager of team X manages X only.
 *
 * Every answer goes through the one capability table (`roleSatisfies`) with
 * the Business edition's deny-by-default for actions it does not name.
 */

import { maySeat, roleSatisfies, strongerRole } from 'holosphere/capabilities.js';
import { ORG_EDITION, type RbacRole } from './types.js';

const BUSINESS = { edition: ORG_EDITION } as const;

/** The organization ranks that carry into every team. */
export function isSteward(rank: RbacRole | null | undefined): boolean {
  return rank === 'owner' || rank === 'admin';
}

/** A key's effective rank in a team: its team seat, or its organization rank when that is owner/admin — the stronger. */
export function teamRank(orgRank: RbacRole | null | undefined, seatInTeam: RbacRole | null | undefined): RbacRole | null {
  return strongerRole(isSteward(orgRank) ? orgRank : null, seatInTeam ?? null);
}

/** May a key of this organization rank do `action` at the organization level? */
export function mayInOrg(orgRank: RbacRole | null | undefined, action: string): boolean {
  return roleSatisfies(orgRank ?? null, action, BUSINESS);
}

/** May a key do `action` in a team, given its organization rank and its seat in the team? */
export function mayInTeam(orgRank: RbacRole | null | undefined, seatInTeam: RbacRole | null | undefined, action: string): boolean {
  return roleSatisfies(teamRank(orgRank, seatInTeam), action, BUSINESS);
}

/**
 * Which roles a key may hand out in a scope (an invite, a seat): the ones
 * the `_members` fold would let it seat. Strongest first.
 */
export function grantableRoles(rankInScope: RbacRole | null | undefined): RbacRole[] {
  const all: RbacRole[] = ['owner', 'admin', 'manager', 'member', 'guest', 'viewer'];
  return all.filter((r) => maySeat(rankInScope ?? undefined, undefined, r));
}

/** May a key with this rank in the scope seat (or invite) someone at `role` there? */
export function mayGrant(rankInScope: RbacRole | null | undefined, role: RbacRole): boolean {
  return maySeat(rankInScope ?? undefined, undefined, role);
}

/**
 * The organization seat a team invite also brings: the team role, capped at
 * `member` (a team's manager is a member of the organization, not its
 * manager).
 */
export function orgSeatForTeamRole(role: RbacRole): RbacRole {
  return role === 'guest' || role === 'viewer' ? role : 'member';
}
