// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The organization record: creating one, reading it, changing it.
 *
 * An organization is a key-founded holon whose `settings.organization` (a
 * GUARDED field: only an owner's or admin's envelope counts) says it runs the
 * Business edition. A holon without that field is a community holon and
 * nothing here changes it — the edition is opt-in, per holon.
 */

import type { HoloSphere } from 'holosphere';
import { isRole, roleSatisfies } from 'holosphere/capabilities.js';
import { writeAcceptance } from '../holosphere/authority.js';
import { foundHolon, newHolonIdFor, type RandomBytes } from '../protocol/founding.js';
import { FEATURES, featureEnabled, parseFeatureOverrides, type FeatureId, type FeatureOverrides } from '../edition/features.js';
import { ORG_EDITION, ORGANIZATION_FIELD, type Organization, type OrganizationSettings, type RbacRole } from './types.js';

export const DEFAULT_INVITE_TTL_DAYS = 14;
export const DEFAULT_PLAN = 'trial';

/** A URL-safe handle from a name: lowercase ASCII, hyphenated, at most 48 characters. */
export function slugify(name: string): string {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
}

/** Is this a well-formed slug? */
export function isSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(value);
}

/** One module row as the admin area shows it: on or off, and whether an admin may flip it. */
export interface OrgModuleRow {
  id: FeatureId;
  enabled: boolean;
  toggleable: boolean;
}

/**
 * The organization's modules: the edition's feature registry
 * (`@holons/core/edition`) read with this holon's `settings.features`
 * overrides. One table decides; this only lays it out for the admin area.
 */
export function orgModules(settings: unknown): OrgModuleRow[] {
  const s = settings && typeof settings === 'object' ? (settings as Record<string, unknown>) : {};
  const overrides = parseFeatureOverrides(s.features);
  return FEATURES.filter((d) => d.id !== 'admin').map((d) => ({ id: d.id, enabled: featureEnabled(ORG_EDITION, d.id, overrides), toggleable: d.toggle[ORG_EDITION] }));
}

function normalizeSettings(raw: unknown): OrganizationSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<OrganizationSettings>;
  const ttl = Number(r.inviteTtlDays);
  return {
    defaultInviteRole: isRole(r.defaultInviteRole) && r.defaultInviteRole !== 'owner' ? r.defaultInviteRole : 'member',
    inviteTtlDays: Number.isFinite(ttl) && ttl >= 1 && ttl <= 90 ? Math.floor(ttl) : DEFAULT_INVITE_TTL_DAYS,
  };
}

/**
 * The organization record a holon's settings carry, normalized; null when
 * the holon is not an organization (a community holon).
 */
export function organizationOf(settings: unknown, holonId?: string): Organization | null {
  const s = settings && typeof settings === 'object' ? (settings as Record<string, unknown>) : null;
  const raw = s?.[ORGANIZATION_FIELD];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<Organization>;
  const id = String(r.id ?? holonId ?? s?.id ?? '').trim();
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : '';
  if (!id || !name) return null;
  return {
    id,
    name,
    slug: isSlug(r.slug) ? r.slug : slugify(name) || id,
    edition: ORG_EDITION,
    plan: typeof r.plan === 'string' && r.plan.trim() ? r.plan.trim() : DEFAULT_PLAN,
    owner: typeof r.owner === 'string' ? r.owner.toLowerCase() : '',
    ...(typeof r.parentId === 'string' && r.parentId.trim() && r.parentId.trim() !== id ? { parentId: r.parentId.trim() } : {}),
    settings: normalizeSettings(r.settings),
    createdAt: Number(r.createdAt) || 0,
    ...(Number(r.updatedAt) ? { updatedAt: Number(r.updatedAt) } : {}),
  };
}

/** Is this holon an organization? (A holon without an organization record is a community holon.) */
export function isOrganization(settings: unknown): boolean {
  return organizationOf(settings) !== null;
}

// ── I/O ────────────────────────────────────────────────────────────────────

export async function readSettings(hs: HoloSphere, holon: string): Promise<Record<string, unknown>> {
  try {
    const raw = await hs.get(holon, 'settings', holon);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
  } catch {
    return {};
  }
}

/** Write settings fields, keeping the rest of the record. */
export async function writeSettingsFields(hs: HoloSphere, holon: string, fields: Record<string, unknown>): Promise<void> {
  const existing = await readSettings(hs, holon);
  await hs.put(holon, 'settings', { ...existing, ...fields, id: holon });
}

/** Write one settings field, keeping the rest of the record. */
export async function writeSettingsField(hs: HoloSphere, holon: string, field: string, value: unknown): Promise<void> {
  await writeSettingsFields(hs, holon, { [field]: value });
}

/** This key's rank in a holon right now (null: not seated; `owner` for an open holon's would-be founder is NOT assumed). */
export async function myRank(hs: HoloSphere, holon: string, pubkey?: string): Promise<RbacRole | null> {
  const standing = await writeAcceptance(hs, holon, pubkey);
  if (standing.status !== 'accepted') return null;
  return (standing.rank ?? standing.role ?? null) as RbacRole | null;
}

/** Throw unless `rank` satisfies `action` (business rules: unknown actions are denied). */
export function assertMay(rank: RbacRole | null, action: string, what: string): void {
  if (!roleSatisfies(rank, action, { edition: ORG_EDITION })) {
    throw new Error(`${what}: your role (${rank ?? 'none'}) cannot do this here`);
  }
}

export interface CreateOrganizationInput {
  name: string;
  slug?: string;
  plan?: string;
  /** Module switches (`settings.features`) to start with; the edition's defaults otherwise. */
  features?: FeatureOverrides;
  /** The organization this one is a division of (see `createDivision`, which also links the two). */
  parentId?: string;
  /** Injectable for specs. */
  randomBytes?: RandomBytes;
  now?: () => number;
}

/**
 * Found a new organization with this instance's key, which becomes its
 * genesis — its first owner — and write the organization record with the
 * org edition switch (`settings.edition`) and any module overrides.
 */
export async function createOrganization(hs: HoloSphere, input: CreateOrganizationInput): Promise<Organization> {
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('createOrganization: a name is required');
  const slug = input.slug !== undefined ? String(input.slug) : slugify(name);
  if (!isSlug(slug)) throw new Error(`createOrganization: '${slug}' is not a valid slug (lowercase letters, digits, hyphens)`);
  const id = newHolonIdFor(hs, input.randomBytes);
  const { anchor } = await foundHolon(hs, id, { name });
  const now = (input.now ?? Date.now)();
  const org: Organization = {
    id,
    name,
    slug,
    edition: ORG_EDITION,
    plan: input.plan?.trim() || DEFAULT_PLAN,
    owner: anchor,
    ...(input.parentId?.trim() ? { parentId: input.parentId.trim() } : {}),
    settings: { defaultInviteRole: 'member', inviteTtlDays: DEFAULT_INVITE_TTL_DAYS },
    createdAt: now,
  };
  const features = toggleableOverrides(input.features);
  await writeSettingsFields(hs, id, {
    [ORGANIZATION_FIELD]: org,
    edition: ORG_EDITION,
    ...(Object.keys(features).length ? { features } : {}),
  });
  return org;
}

/** The organization record of `holon`, or null when it is a community holon. */
export async function readOrganization(hs: HoloSphere, holon: string): Promise<Organization | null> {
  return organizationOf(await readSettings(hs, holon), holon);
}

export interface OrganizationPatch {
  name?: string;
  slug?: string;
  defaultInviteRole?: RbacRole;
  inviteTtlDays?: number;
  /** Owner only. */
  plan?: string;
  now?: () => number;
}

/**
 * Change the organization record. Name, slug and invite defaults
 * need `org.settings` (admin); the plan needs `org.billing` (owner).
 */
export async function updateOrganization(hs: HoloSphere, holon: string, patch: OrganizationPatch): Promise<Organization> {
  const org = await readOrganization(hs, holon);
  if (!org) throw new Error('updateOrganization: not an organization');
  const rank = await myRank(hs, holon);
  assertMay(rank, 'org.settings', 'updateOrganization');
  if (patch.plan !== undefined) assertMay(rank, 'org.billing', 'updateOrganization (plan)');
  const next: Organization = { ...org, settings: { ...org.settings } };
  if (patch.name !== undefined) {
    const n = String(patch.name).trim();
    if (!n) throw new Error('updateOrganization: the name cannot be empty');
    next.name = n;
  }
  if (patch.slug !== undefined) {
    if (!isSlug(patch.slug)) throw new Error(`updateOrganization: '${patch.slug}' is not a valid slug`);
    next.slug = patch.slug;
  }
  if (patch.defaultInviteRole !== undefined) {
    if (!isRole(patch.defaultInviteRole) || patch.defaultInviteRole === 'owner') throw new Error('updateOrganization: invalid default invite role');
    next.settings.defaultInviteRole = patch.defaultInviteRole;
  }
  if (patch.inviteTtlDays !== undefined) next.settings = normalizeSettings({ ...next.settings, inviteTtlDays: patch.inviteTtlDays });
  if (patch.plan !== undefined) next.plan = String(patch.plan).trim() || DEFAULT_PLAN;
  next.updatedAt = (patch.now ?? Date.now)();
  await writeSettingsField(hs, holon, ORGANIZATION_FIELD, next);
  return next;
}

/** Keep only overrides the org edition lets an admin flip. */
export function toggleableOverrides(value: unknown): FeatureOverrides {
  const out: FeatureOverrides = {};
  for (const [k, v] of Object.entries(parseFeatureOverrides(value))) {
    const def = FEATURES.find((d) => d.id === k);
    if (def?.toggle[ORG_EDITION]) out[k as FeatureId] = v;
  }
  return out;
}

/**
 * Switch modules on or off (`settings.features`, a guarded field). Needs
 * `org.settings` (admin). Features the org edition does not let an admin
 * flip are refused, not silently dropped. Returns the stored overrides.
 */
export async function setOrgModules(hs: HoloSphere, holon: string, changes: FeatureOverrides): Promise<FeatureOverrides> {
  if (!(await readOrganization(hs, holon))) throw new Error('setOrgModules: not an organization');
  assertMay(await myRank(hs, holon), 'org.settings', 'setOrgModules');
  const wanted = parseFeatureOverrides(changes);
  const allowed = toggleableOverrides(wanted);
  const refused = Object.keys(wanted).filter((k) => !(k in allowed));
  if (refused.length) throw new Error(`setOrgModules: ${refused.join(', ')} cannot be switched in this edition`);
  const settings = await readSettings(hs, holon);
  const next = { ...parseFeatureOverrides(settings.features), ...allowed };
  await writeSettingsFields(hs, holon, { features: next });
  return next;
}
