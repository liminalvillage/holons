// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Divisions: organizations inside an organization.
 *
 * A team (./teams.ts) is part of its organization: the organization's
 * stewards decide its tree and run it. A division is an organization of its
 * own — its own people and roles, invites, modules and settings — that
 * belongs to a parent organization. On the wire it is a federation partner
 * of the parent:
 *
 *   - the division's organization record names the parent (`parentId`,
 *     a guarded field: only the division's owners or admins decide it);
 *   - the parent's federation record links the division (an ambassador's
 *     word, `federation` in the capability table).
 *
 * A division counts only when BOTH halves agree, so no organization can
 * claim to be another's division, and no parent can annex an organization
 * whose people did not say so. Nothing else stores the list.
 *
 * What flows between them (`DIVISION_LENSES`): the division's tasks and
 * schedule roll up to the parent; the parent's announcements reach the
 * division.
 */

import type { HoloSphere } from 'holosphere';
import { normalizePubkey } from '../users/keys.js';
import type { RandomBytes } from '../protocol/founding.js';
import { setFederationPartner } from '../federation/partners.js';
import { getFederationSnapshot } from '../federation/snapshot.js';
import { publicationAllowed } from '../tenant/policy.js';
import { assertMay, createOrganization, myRank, readOrganization, readSettings, toggleableOverrides } from './organization.js';
import { seatKey, seatsOf } from './seats.js';
import type { Organization } from './types.js';

/** The lenses a division link carries, from the PARENT's side. */
export const DIVISION_LENSES = Object.freeze({
  /** What the parent receives from each division: tasks and the schedule (both live in `quests`). */
  inbound: Object.freeze(['quests']),
  /** What the parent sends to each division. */
  outbound: Object.freeze(['announcements']),
});

/**
 * Can this deployment link divisions at all? A division IS a federation
 * link, and an organisation tenant starts with federation off
 * (`HOLONS_PUBLISH`, core/tenant): there, no division can be created.
 */
export function divisionsAvailable(hs: HoloSphere | null | undefined): boolean {
  return publicationAllowed(hs, 'federation');
}

/** One division as its parent lists it. */
export interface Division {
  id: string;
  name: string;
  slug: string;
  createdAt: number;
}

export interface CreateDivisionInput {
  name: string;
  slug?: string;
  /** The key that heads the division (seated as its admin, and as a member of the parent when not seated there yet). */
  lead?: string | null;
  randomBytes?: RandomBytes;
  now?: () => number;
}

/**
 * Create a division of `parent`: found a new organization with this key
 * (its first owner), naming the parent; seat the parent's owners and admins
 * in it at the same rank, so the division stays reachable when its founder
 * leaves; seat the lead as its admin; and link the two through federation.
 * Starts with the parent's module switches. Needs `org.divisions` (admin)
 * in the parent.
 */
export async function createDivision(hs: HoloSphere, parent: string, input: CreateDivisionInput): Promise<Organization> {
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('createDivision: a name is required');
  // Checked before anything is written: a division founded but never linked would be an orphan.
  if (!divisionsAvailable(hs)) throw new Error('createDivision: divisions are off in this deployment (federation is not enabled: HOLONS_PUBLISH)');
  const parentOrg = await readOrganization(hs, parent);
  if (!parentOrg) throw new Error('createDivision: the parent is not an organization');
  assertMay(await myRank(hs, parent), 'org.divisions', 'createDivision');
  const lead = input.lead ? normalizePubkey(input.lead) : null;
  if (input.lead && !lead) throw new Error('createDivision: the lead is not a valid key');

  const parentSettings = await readSettings(hs, parent);
  const division = await createOrganization(hs, {
    name,
    ...(input.slug !== undefined ? { slug: input.slug } : {}),
    plan: parentOrg.plan,
    features: toggleableOverrides(parentSettings.features),
    parentId: parent,
    randomBytes: input.randomBytes,
    now: input.now,
  });

  const me = String(hs.currentPubkey ?? '').toLowerCase();
  const parentSeats = await seatsOf(hs, parent);
  for (const [pub, rank] of parentSeats) {
    if (pub === me || (rank !== 'owner' && rank !== 'admin')) continue;
    await seatKey(hs, division.id, pub, rank);
  }
  if (lead && lead !== me) {
    const have = (await seatsOf(hs, division.id)).get(lead);
    if (have !== 'owner' && have !== 'admin') await seatKey(hs, division.id, lead, 'admin');
    if (!parentSeats.has(lead)) await seatKey(hs, parent, lead, 'member');
  }

  // This key is an admin of the parent and the division's founder, so it
  // writes both halves of the link.
  await setFederationPartner(hs, parent, division.id, {
    inbound: [...DIVISION_LENSES.inbound],
    outbound: [...DIVISION_LENSES.outbound],
    partnerName: division.name,
    holonName: parentOrg.name,
  });
  return division;
}

async function linkedPartners(hs: HoloSphere, holon: string): Promise<Set<string>> {
  try {
    return new Set((await getFederationSnapshot(hs, holon)).federated);
  } catch {
    return new Set();
  }
}

/**
 * The divisions of `parent`: its federation partners whose own organization
 * record names it as their parent. Sorted by name.
 */
export async function readDivisions(hs: HoloSphere, parent: string): Promise<Division[]> {
  const partners = [...(await linkedPartners(hs, parent))];
  const orgs = await Promise.all(partners.map((id) => readOrganization(hs, id).catch(() => null)));
  return orgs
    .filter((o): o is Organization => !!o && o.parentId === parent)
    .map((o) => ({ id: o.id, name: o.name, slug: o.slug, createdAt: o.createdAt }))
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}

/**
 * The organization `holon` is a division of, when the parent agrees (its
 * federation record links `holon`); null otherwise.
 */
export async function readParentOrganization(hs: HoloSphere, holon: string): Promise<Organization | null> {
  const org = await readOrganization(hs, holon);
  if (!org?.parentId) return null;
  const parent = await readOrganization(hs, org.parentId).catch(() => null);
  if (!parent) return null;
  return (await linkedPartners(hs, parent.id)).has(holon) ? parent : null;
}

/**
 * The organizations above `holon`, from the top down (not including it):
 * what a breadcrumb shows. Stops at a broken or one-sided link, a loop, or
 * `maxDepth` levels.
 */
export async function organizationPath(hs: HoloSphere, holon: string, maxDepth = 6): Promise<Organization[]> {
  const out: Organization[] = [];
  const seen = new Set<string>([holon]);
  let cur = holon;
  while (out.length < maxDepth) {
    const parent = await readParentOrganization(hs, cur);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    out.unshift(parent);
    cur = parent.id;
  }
  return out;
}
