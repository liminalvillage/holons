// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The people of an organization: who sits where, at what rank, and the
 * writes that change it.
 *
 * Both logs are the truth — the organization holon's and each team's — and
 * this module only folds them into one directory (`buildMemberDirectory`) and
 * routes a change to the log it belongs in. Promoting someone to owner or
 * admin also seats them in every team (`syncTeamStewards`), so a steward runs
 * every team on the wire, not only on screen.
 */

import type { HoloSphere } from 'holosphere';
import { isRole } from 'holosphere/capabilities.js';
import { normalizePubkey } from '../users/keys.js';
import { isSteward } from './rbac.js';
import { seatKey, seatsOf, unseatKey } from './seats.js';
import { readTeams } from './teams.js';
import type { OrgMember, RbacRole } from './types.js';

const STRENGTH: Record<RbacRole, number> = { owner: 0, admin: 1, manager: 2, member: 3, guest: 4, viewer: 5 };

/**
 * One row per person: their organization rank (null when they sit only in
 * teams) and every team seat. Strongest rank first, then by key.
 */
export function buildMemberDirectory(orgSeats: ReadonlyMap<string, RbacRole>, teamSeats: ReadonlyMap<string, ReadonlyMap<string, RbacRole>>): OrgMember[] {
  const rows = new Map<string, OrgMember>();
  const row = (k: string) => {
    if (!rows.has(k)) rows.set(k, { pubkey: k, rank: null, teams: [] });
    return rows.get(k)!;
  };
  for (const [k, r] of orgSeats) row(k).rank = r;
  for (const [team, seats] of teamSeats) {
    for (const [k, r] of seats) {
      // A steward's seat in a team mirrors their organization rank: not a team membership worth listing.
      if (isSteward(orgSeats.get(k)) && isSteward(r)) continue;
      row(k).teams.push({ team, rank: r });
    }
  }
  const strength = (m: OrgMember) => (m.rank ? STRENGTH[m.rank] : 9);
  return [...rows.values()]
    .map((m) => ({ ...m, teams: m.teams.sort((a, b) => (a.team < b.team ? -1 : 1)) }))
    .sort((a, b) => strength(a) - strength(b) || (a.pubkey < b.pubkey ? -1 : 1));
}

/** Every team's seats, keyed by team id. */
export async function teamSeatsOf(hs: HoloSphere, org: string): Promise<Map<string, Map<string, RbacRole>>> {
  const out = new Map<string, Map<string, RbacRole>>();
  for (const t of await readTeams(hs, org)) out.set(t.id, await seatsOf(hs, t.id));
  return out;
}

/** The organization's directory, read from its log and every team's. */
export async function listOrgMembers(hs: HoloSphere, org: string): Promise<OrgMember[]> {
  return buildMemberDirectory(await seatsOf(hs, org), await teamSeatsOf(hs, org));
}

function keyOrThrow(pubkey: string, what: string): string {
  const k = normalizePubkey(pubkey);
  if (!k) throw new Error(`${what}: not a valid key`);
  return k;
}

/**
 * Bring every team's steward seats in line with the organization: each
 * owner/admin is seated at their rank; a team seat at owner/admin held by a
 * key that is no longer a steward is lowered to member. Skips what this key
 * may not change. Returns the teams it touched.
 */
export async function syncTeamStewards(hs: HoloSphere, org: string): Promise<string[]> {
  const orgSeats = await seatsOf(hs, org);
  const touched: string[] = [];
  for (const t of await readTeams(hs, org)) {
    const seats = await seatsOf(hs, t.id);
    let changed = false;
    for (const [k, r] of orgSeats) {
      if (!isSteward(r) || seats.get(k) === r) continue;
      try { changed = (await seatKey(hs, t.id, k, r)) || changed; } catch { /* not ours to change */ }
    }
    for (const [k, r] of seats) {
      if (!isSteward(r) || isSteward(orgSeats.get(k))) continue;
      try { changed = (await seatKey(hs, t.id, k, 'member')) || changed; } catch { /* the team's genesis, or not ours */ }
    }
    if (changed) touched.push(t.id);
  }
  return touched;
}

/** Set (or change) a person's organization rank; owners and admins are mirrored into every team. */
export async function setOrgRole(hs: HoloSphere, org: string, pubkey: string, rank: RbacRole): Promise<void> {
  if (!isRole(rank)) throw new Error(`setOrgRole: unknown role ${String(rank)}`);
  const key = keyOrThrow(pubkey, 'setOrgRole');
  const before = (await seatsOf(hs, org)).get(key);
  await seatKey(hs, org, key, rank);
  if (isSteward(rank) || isSteward(before)) await syncTeamStewards(hs, org);
}

/** Set a person's seat in one team (null unseats them from it). Managers of the team may do this for member/guest/viewer seats. */
export async function setTeamRole(hs: HoloSphere, team: string, pubkey: string, rank: RbacRole | null): Promise<void> {
  const key = keyOrThrow(pubkey, 'setTeamRole');
  if (rank === null) {
    await unseatKey(hs, team, key);
    return;
  }
  if (!isRole(rank)) throw new Error(`setTeamRole: unknown role ${String(rank)}`);
  await seatKey(hs, team, key, rank);
}

/**
 * May this caller have the tenant signer stop `target` — a key that was
 * just removed from `org`? The shared tier has no relay-side NIP-43 removal to
 * follow, so the web server asks the signer itself, after checking the one
 * thing the signer cannot: that the caller still ranks to unseat people
 * (owner, admin or manager) and that the target no longer holds a seat.
 * Returns why not, or null.
 */
export function whyNotOffboard(orgSeats: ReadonlyMap<string, RbacRole>, caller: string, target: string): string | null {
  const me = String(caller).toLowerCase();
  const key = String(target).toLowerCase();
  if (me === key) return 'You cannot offboard your own key here.';
  const rank = orgSeats.get(me);
  if (!rank || !['owner', 'admin', 'manager'].includes(rank)) return 'Only an owner, admin or manager can offboard a member.';
  if (orgSeats.has(key)) return 'That key still holds a seat: remove it from the organization first.';
  return null;
}

/**
 * Remove a person from the organization: unseat them from every team and
 * then from the organization itself. Their past writes keep counting (as-of-
 * time membership); nothing they sign from now on does. Returns the holons
 * they could not be removed from (a team's genesis key, or a seat this key
 * may not touch).
 */
export async function removeFromOrg(hs: HoloSphere, org: string, pubkey: string): Promise<string[]> {
  const key = keyOrThrow(pubkey, 'removeFromOrg');
  const left: string[] = [];
  for (const t of await readTeams(hs, org)) {
    try { await unseatKey(hs, t.id, key); } catch { left.push(t.id); }
  }
  await unseatKey(hs, org, key);
  return left;
}
