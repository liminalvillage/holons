// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/roles — Holosphere persistence helpers.
//
// Thin wrappers over the `roles` lens that apply the pure operations. Extracted
// from packages/telegram-ui/src/Roles.ts.

import { createChecklist } from '../checklists/operations.js';
import { CHECKLIST_TYPES, type Checklist, type ChecklistStore } from '../checklists/types.js';
import { createRole, incrementRoleCount, normalizeRole } from './operations.js';
import type { Role, RoleCountUser, RolesDB } from './types.js';

export const ROLES_LENS = 'roles';
const USERS_LENS = 'users';
const CHECKLISTS_LENS = 'checklists';

/** List all roles for a holon, participants normalised. */
export async function listRoles(
  db: RolesDB,
  holonId: string | number
): Promise<Role[]> {
  const list = ((await db.getAll(String(holonId), ROLES_LENS)) ?? []) as Role[];
  return list.filter(Boolean).map(normalizeRole);
}

/** Fetch one role by id, or null. */
export async function getRole(
  db: RolesDB,
  holonId: string | number,
  roleId: string
): Promise<Role | null> {
  const role = (await db.get(String(holonId), ROLES_LENS, roleId)) as Role | null;
  return role ? normalizeRole(role) : null;
}

/** Fetch one role by (unique) title, or null. */
export async function getRoleByTitle(
  db: RolesDB,
  holonId: string | number,
  title: string
): Promise<Role | null> {
  const roles = await listRoles(db, holonId);
  return roles.find(r => r.title === title) ?? null;
}

/** Persist a role. */
export async function saveRole(
  db: RolesDB,
  holonId: string | number,
  role: Role
): Promise<void> {
  await db.put(String(holonId), ROLES_LENS, role);
}

/** A role by id, else by title — how every surface lets a person name one. */
export async function findRole(
  db: RolesDB,
  holonId: string | number,
  idOrTitle: string
): Promise<Role | null> {
  return (await getRole(db, holonId, idOrTitle)) ?? (await getRoleByTitle(db, holonId, idOrTitle));
}

/**
 * Add a new role. Refuses a title that is blank or already names a role (by
 * id or title): saving `createRole` over an existing id would wipe its
 * participants and checklist link, so an edit must go through `updateRole`.
 * Mirrors the Telegram add-role scene's "Role already exists" check.
 */
export async function addRole(
  db: RolesDB,
  holonId: string | number,
  title: string,
  description = ''
): Promise<{ ok: true; role: Role } | { ok: false; reason: 'invalid_title' | 'exists'; role?: Role }> {
  const clean = String(title ?? '').trim();
  if (!clean) return { ok: false, reason: 'invalid_title' };
  const existing = await findRole(db, holonId, clean);
  if (existing) return { ok: false, reason: 'exists', role: existing };
  const role = createRole(clean, description);
  await saveRole(db, holonId, role);
  return { ok: true, role };
}

/**
 * Edit a role's description and/or title, keeping everything else (id,
 * participants, checklist link, schedule, created). The id never changes, so
 * links to the role keep working; a renamed role's linked checklist gets the
 * new title as its display title. A title already used by another role is
 * refused.
 */
export async function updateRole(
  db: RolesDB,
  holonId: string | number,
  idOrTitle: string,
  patch: { title?: string; description?: string }
): Promise<
  | { ok: true; role: Role }
  | { ok: false; reason: 'not_found' | 'invalid_title' | 'title_taken' }
> {
  const holon = String(holonId);
  const raw = (await db.get(holon, ROLES_LENS, idOrTitle)) as Role | null;
  const current = raw ?? (await getRoleByTitle(db, holon, idOrTitle));
  if (!current) return { ok: false, reason: 'not_found' };
  const next: Role = { ...current };
  if (patch.description !== undefined) next.description = patch.description;
  if (patch.title !== undefined) {
    const title = patch.title.trim();
    if (!title) return { ok: false, reason: 'invalid_title' };
    if (title !== current.title) {
      const clash = await findRole(db, holon, title);
      if (clash && clash.id !== current.id) return { ok: false, reason: 'title_taken' };
      next.title = title;
    }
  }
  await saveRole(db, holon, next);
  if (next.title !== current.title && next.checklistId) {
    const cl = (await db.get(holon, CHECKLISTS_LENS, next.checklistId)) as Checklist | null;
    if (cl) await db.put(holon, CHECKLISTS_LENS, { ...cl, parentTitle: next.title });
  }
  return { ok: true, role: next };
}

/**
 * The role's checklist, created and linked when it has none. Uses the linked
 * `role.checklistId` when it resolves; else adopts a role checklist already
 * naming the role (`roleId`); else creates a `role` checklist (named `name`,
 * default "<title> checklist") and writes `role.checklistId` back — the link
 * the Telegram role checklist button makes.
 */
export async function ensureRoleChecklist(
  db: RolesDB,
  holonId: string | number,
  idOrTitle: string,
  opts: { name?: string; creator?: string | number | null } = {}
): Promise<
  | { ok: true; role: Role; checklist: Checklist; created: boolean }
  | { ok: false; reason: 'role_not_found' | 'invalid_name' | 'exists' }
> {
  const holon = String(holonId);
  const role = await findRole(db, holon, idOrTitle);
  if (!role) return { ok: false, reason: 'role_not_found' };
  const store = db as unknown as ChecklistStore;

  let checklist: Checklist | null = null;
  if (role.checklistId) {
    checklist = (await db.get(holon, CHECKLISTS_LENS, role.checklistId)) as Checklist | null;
  }
  let created = false;
  if (!checklist) {
    const all = ((await db.getAll(holon, CHECKLISTS_LENS)) ?? []) as Checklist[];
    checklist = all.find((c) => c && String(c.roleId ?? '') === String(role.id)) ?? null;
  }
  if (!checklist) {
    const name = (opts.name ?? `${role.title} checklist`).replace(/_/g, ' ').trim();
    const made = await createChecklist(store, holon, name, {
      type: CHECKLIST_TYPES.ROLE,
      creator: opts.creator ?? null,
      roleId: role.id,
      parentTitle: role.title,
      holonId: holon,
    });
    if (!made.ok) return { ok: false, reason: made.reason === 'exists' ? 'exists' : 'invalid_name' };
    checklist = made.checklist;
    created = true;
  }
  if (role.checklistId !== checklist.id) {
    role.checklistId = checklist.id;
    await saveRole(db, holon, role);
  }
  return { ok: true, role, checklist, created };
}

/**
 * Delete a role and its linked checklist (best-effort). Mirrors the cascade the
 * Telegram bot performed inline so a removed role never orphans its checklist.
 */
export async function deleteRoleWithChecklist(
  db: RolesDB,
  holonId: string | number,
  role: Role
): Promise<void> {
  const holon = String(holonId);
  if (role.checklistId) {
    await db.delete(holon, CHECKLISTS_LENS, role.checklistId).catch(() => {});
  }
  await db.delete(holon, ROLES_LENS, role.id);
}

/**
 * Clear participants from every role, first tallying each departing member's
 * stint onto their user record (`roles[roleId] += 1`). Returns the cleared
 * roles. This is the persistence-side of the Telegram "clear all roles" button.
 */
export async function clearAllRoles(
  db: RolesDB,
  holonId: string | number
): Promise<Role[]> {
  const holon = String(holonId);
  const roles = await listRoles(db, holon);
  for (const role of roles) {
    for (const participant of role.participants) {
      if (participant.id == null) continue;
      const user = (await db.get(
        holon,
        USERS_LENS,
        participant.id
      )) as RoleCountUser | null;
      if (!user) continue;
      await db.put(holon, USERS_LENS, incrementRoleCount(user, role.id));
    }
    role.participants = [];
    await db.put(holon, ROLES_LENS, role);
  }
  return roles;
}
