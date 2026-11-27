// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Teams: the organization's parent/child structure.
 *
 * Each team is a holon of its own (its content, its `_members` log — a
 * manager of team X is seated as `manager` in X's log). Which teams exist,
 * what they are called, who leads them and whom they report to lives in the
 * organization holon's guarded `settings.orgTeams` — one map an owner or
 * admin signs, so a member can never re-parent a department or crown a lead.
 *
 * Reading the tree is pure (`buildTeamTree`, `teamPath`, `reportingChain`):
 * a broken pointer or a cycle never loses a team, it surfaces as a root.
 */

import type { HoloSphere } from 'holosphere';
import { normalizePubkey } from '../users/keys.js';
import { foundHolon, newHolonIdFor, type RandomBytes } from '../protocol/founding.js';
import { assertMay, myRank, readSettings, writeSettingsField } from './organization.js';
import { seatKey, seatsOf } from './seats.js';
import { TEAMS_FIELD, type Team, type TeamKind, type TeamNode } from './types.js';

const KINDS: readonly TeamKind[] = ['team', 'department', 'circle'];

function normalizeTeam(id: string, raw: unknown): Team | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<Team>;
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (!id || !name) return null;
  return {
    id,
    name,
    kind: KINDS.includes(r.kind as TeamKind) ? (r.kind as TeamKind) : 'team',
    parentId: typeof r.parentId === 'string' && r.parentId && r.parentId !== id ? r.parentId : null,
    lead: typeof r.lead === 'string' && r.lead ? r.lead.toLowerCase() : null,
    ...(typeof r.description === 'string' && r.description.trim() ? { description: r.description.trim() } : {}),
    ...(r.archived ? { archived: true } : {}),
    createdAt: Number(r.createdAt) || 0,
  };
}

/** The teams an organization's settings carry, normalized, in a stable order (name, then id). */
export function teamsOf(settings: unknown): Team[] {
  const s = settings && typeof settings === 'object' ? (settings as Record<string, unknown>) : null;
  const raw = s?.[TEAMS_FIELD];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const out: Team[] = [];
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const t = normalizeTeam(id, v);
    if (t) out.push(t);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}

function byId(teams: readonly Team[]): Map<string, Team> {
  return new Map(teams.map((t) => [t.id, t]));
}

/**
 * The effective parent of each team: its `parentId` when that team exists
 * (and is shown) and following it never loops back; null otherwise.
 */
function effectiveParents(teams: readonly Team[]): Map<string, string | null> {
  const map = byId(teams);
  const out = new Map<string, string | null>();
  for (const t of teams) {
    let parent = t.parentId && map.has(t.parentId) ? t.parentId : null;
    // Walk up; a loop back to t means t's link is part of a cycle: cut it here.
    const seen = new Set<string>([t.id]);
    let cur = parent;
    while (cur) {
      if (seen.has(cur)) { parent = null; break; }
      seen.add(cur);
      const p = map.get(cur)?.parentId;
      cur = p && map.has(p) ? p : null;
    }
    out.set(t.id, parent);
  }
  return out;
}

/** Would re-parenting `teamId` under `parentId` create a cycle (or point at itself)? */
export function wouldCreateCycle(teams: readonly Team[], teamId: string, parentId: string | null): boolean {
  if (!parentId) return false;
  if (parentId === teamId) return true;
  const map = byId(teams);
  const seen = new Set<string>();
  let cur: string | null = parentId;
  while (cur && !seen.has(cur)) {
    if (cur === teamId) return true;
    seen.add(cur);
    cur = map.get(cur)?.parentId ?? null;
  }
  return false;
}

/** The team tree: roots (teams reporting to the organization) with their children. Archived teams are left out unless asked for. */
export function buildTeamTree(teams: readonly Team[], opts: { includeArchived?: boolean } = {}): TeamNode[] {
  const shown = teams.filter((t) => opts.includeArchived || !t.archived);
  const parents = effectiveParents(shown);
  const kids = new Map<string | null, Team[]>();
  for (const t of shown) {
    const p = parents.get(t.id) ?? null;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p)!.push(t);
  }
  const build = (t: Team, depth: number): TeamNode => ({
    team: t,
    depth,
    children: (kids.get(t.id) ?? []).map((c) => build(c, depth + 1)),
  });
  return (kids.get(null) ?? []).map((t) => build(t, 0));
}

/** Depth-first, the order a list of the tree reads in. */
export function flattenTeamTree(nodes: readonly TeamNode[]): TeamNode[] {
  const out: TeamNode[] = [];
  const walk = (n: TeamNode) => { out.push(n); n.children.forEach(walk); };
  nodes.forEach(walk);
  return out;
}

/** The teams from the top of the organization down to `teamId` (inclusive); [] when unknown. */
export function teamPath(teams: readonly Team[], teamId: string): Team[] {
  const map = byId(teams);
  const parents = effectiveParents(teams);
  const out: Team[] = [];
  let cur: string | null = map.has(teamId) ? teamId : null;
  while (cur) {
    out.unshift(map.get(cur)!);
    cur = parents.get(cur) ?? null;
  }
  return out;
}

/** Every team below `teamId` (not including it). */
export function teamDescendants(teams: readonly Team[], teamId: string): Team[] {
  const parents = effectiveParents(teams);
  const out: Team[] = [];
  const queue = [teamId];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const t of teams) if (parents.get(t.id) === cur) { out.push(t); queue.push(t.id); }
  }
  return out;
}

/**
 * Whom a team reports to, as people: the leads of its ancestors, nearest
 * first (teams without a lead are skipped).
 */
export function reportingChain(teams: readonly Team[], teamId: string): string[] {
  return teamPath(teams, teamId).slice(0, -1).reverse().map((t) => t.lead).filter((l): l is string => !!l);
}

/**
 * Whom a person reports to through the teams they lead or sit in: for a
 * team they lead, the nearest lead above it; for a team they are in, its own
 * lead. Distinct, nearest first.
 */
export function reportsTo(teams: readonly Team[], pubkey: string, memberOf: Iterable<string> = []): string[] {
  const me = pubkey.toLowerCase();
  const out: string[] = [];
  const push = (k: string | null | undefined) => { if (k && k !== me && !out.includes(k)) out.push(k); };
  for (const t of teams) if (t.lead === me) push(reportingChain(teams, t.id)[0]);
  const map = byId(teams);
  for (const id of memberOf) {
    const t = map.get(id);
    if (t && t.lead !== me) push(t.lead);
  }
  return out;
}

// ── I/O ────────────────────────────────────────────────────────────────────

/** The organization's teams. */
export async function readTeams(hs: HoloSphere, org: string): Promise<Team[]> {
  return teamsOf(await readSettings(hs, org));
}

async function writeTeams(hs: HoloSphere, org: string, teams: Team[]): Promise<void> {
  await writeSettingsField(hs, org, TEAMS_FIELD, Object.fromEntries(teams.map((t) => [t.id, t])));
}

export interface CreateTeamInput {
  name: string;
  kind?: TeamKind;
  parentId?: string | null;
  lead?: string | null;
  description?: string;
  randomBytes?: RandomBytes;
  now?: () => number;
}

/**
 * Create a team: found its holon with this key, seat the organization's
 * owners and admins in it (so the team stays theirs to run when its founder
 * leaves) and its lead as manager, then add it to the tree. Needs
 * `org.teams` (admin).
 */
export async function createTeam(hs: HoloSphere, org: string, input: CreateTeamInput): Promise<Team> {
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('createTeam: a name is required');
  assertMay(await myRank(hs, org), 'org.teams', 'createTeam');
  const teams = await readTeams(hs, org);
  const parentId = input.parentId ?? null;
  if (parentId && !teams.some((t) => t.id === parentId)) throw new Error(`createTeam: unknown parent team ${parentId}`);
  const lead = input.lead ? normalizePubkey(input.lead) : null;
  if (input.lead && !lead) throw new Error('createTeam: the lead is not a valid key');

  const id = newHolonIdFor(hs, input.randomBytes);
  await foundHolon(hs, id, { name });
  await writeSettingsField(hs, id, 'parentOrg', org);
  const me = String(hs.currentPubkey ?? '').toLowerCase();
  for (const [pub, rank] of await seatsOf(hs, org)) {
    if (pub === me || (rank !== 'owner' && rank !== 'admin')) continue;
    await seatKey(hs, id, pub, rank);
  }
  if (lead && lead !== me) {
    await seatKey(hs, id, lead, 'manager');
    // A lead is a person of the organization too (a member, unless already more).
    if (!(await seatsOf(hs, org)).has(lead)) await seatKey(hs, org, lead, 'member');
  }

  const team: Team = {
    id,
    name,
    kind: input.kind && KINDS.includes(input.kind) ? input.kind : 'team',
    parentId,
    lead,
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    createdAt: (input.now ?? Date.now)(),
  };
  await writeTeams(hs, org, [...teams, team]);
  return team;
}

export interface TeamPatch {
  name?: string;
  kind?: TeamKind;
  parentId?: string | null;
  lead?: string | null;
  description?: string;
  archived?: boolean;
}

/**
 * Change a team's place or description in the tree. Needs `org.teams`
 * (admin). A new lead is seated as the team's manager (the previous lead
 * keeps their seat: unseat them explicitly).
 */
export async function updateTeam(hs: HoloSphere, org: string, teamId: string, patch: TeamPatch): Promise<Team> {
  assertMay(await myRank(hs, org), 'org.teams', 'updateTeam');
  const teams = await readTeams(hs, org);
  const cur = teams.find((t) => t.id === teamId);
  if (!cur) throw new Error(`updateTeam: unknown team ${teamId}`);
  const next: Team = { ...cur };
  if (patch.name !== undefined) {
    const n = String(patch.name).trim();
    if (!n) throw new Error('updateTeam: the name cannot be empty');
    next.name = n;
  }
  if (patch.kind !== undefined && KINDS.includes(patch.kind)) next.kind = patch.kind;
  if (patch.description !== undefined) {
    const d = String(patch.description).trim();
    if (d) next.description = d;
    else delete next.description;
  }
  if (patch.archived !== undefined) {
    if (patch.archived) next.archived = true;
    else delete next.archived;
  }
  if (patch.parentId !== undefined) {
    const p = patch.parentId || null;
    if (p && !teams.some((t) => t.id === p)) throw new Error(`updateTeam: unknown parent team ${p}`);
    if (wouldCreateCycle(teams, teamId, p)) throw new Error('updateTeam: a team cannot report to itself or to a team below it');
    next.parentId = p;
  }
  if (patch.lead !== undefined) {
    const lead = patch.lead ? normalizePubkey(patch.lead) : null;
    if (patch.lead && !lead) throw new Error('updateTeam: the lead is not a valid key');
    next.lead = lead;
    if (lead) {
      const have = (await seatsOf(hs, teamId)).get(lead);
      if (have !== 'owner' && have !== 'admin') await seatKey(hs, teamId, lead, 'manager');
    }
  }
  await writeTeams(hs, org, teams.map((t) => (t.id === teamId ? next : t)));
  return next;
}
