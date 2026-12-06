// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Feature registry: ONE table says which product modules each edition shows.
// The kiosk is the community edition and the web dashboard the org (Business)
// edition; each app pins its own, admins toggle modules per holon.
// Surfaces gate tabs/routes by asking `featureEnabled`, never with ad hoc
// `if (edition === 'org')` checks.

export type Edition = 'community' | 'org';

export const EDITIONS: readonly Edition[] = ['community', 'org'];
export const DEFAULT_EDITION: Edition = 'community';

export type FeatureId =
  | 'tasks'
  | 'calendar'
  | 'checklists'
  | 'roles'
  | 'budgets'
  | 'library'
  | 'inventory'
  | 'offers'
  | 'scoring'
  | 'leaderboards'
  | 'lunations'
  | 'onchain'
  | 'hexScales'
  | 'dna'
  | 'federation'
  | 'purchasing'
  | 'vouchers'
  | 'admin';

export interface FeatureDef {
  id: FeatureId;
  /** Shown in the given edition by default. */
  editions: Record<Edition, boolean>;
  /**
   * An admin may flip this feature on/off per holon (`settings.features`) in
   * the given edition. Non-toggleable features follow the edition and nothing
   * else. `onchain` is deliberately never toggleable in org: the company
   * product ships without it.
   */
  toggle: Record<Edition, boolean>;
}

const f = (
  id: FeatureId,
  community: boolean,
  org: boolean,
  toggleCommunity: boolean,
  toggleOrg: boolean,
): FeatureDef => ({
  id,
  editions: { community, org },
  toggle: { community: toggleCommunity, org: toggleOrg },
});

export const FEATURES: readonly FeatureDef[] = [
  f('tasks', true, true, false, false),
  f('calendar', true, true, false, false),
  f('checklists', true, true, true, true),
  f('roles', true, true, true, true),
  // Flows: on-chain pot in community; off-chain budget / bonus-pool calculator in org.
  f('budgets', true, true, false, false),
  f('library', true, false, true, true),
  // Stock / inventory (core/inventory): a company's supplies, on in both.
  f('inventory', true, true, true, true),
  // Offers & needs matched across holons and hex scales (core/offers): a
  // community commons; a company may opt in.
  f('offers', true, false, true, true),
  // Value-equation scoring: always on in community; opt-in, admin-controlled in org.
  f('scoring', true, false, false, true),
  f('leaderboards', true, false, false, true),
  f('lunations', true, false, false, false),
  f('onchain', true, false, false, false),
  f('hexScales', true, false, false, false),
  f('dna', true, false, false, false),
  f('federation', true, true, true, true),
  // Shared purchases (core/purchases): pool orders to reach a supplier's
  // cheaper price tiers. A company tool; the kiosk has no surface yet.
  f('purchasing', false, true, false, true),
  // Vouchers an organisation issues, gives, redeems and swaps (core/vouchers).
  f('vouchers', false, true, false, true),
  // The organization admin area (core/org): members, teams, invites, modules.
  f('admin', false, true, false, false),
];

const BY_ID: Record<string, FeatureDef> = Object.fromEntries(
  FEATURES.map((d) => [d.id, d]),
);

/** Admin overrides, as stored on the holon settings doc (`settings.features`). */
export type FeatureOverrides = Partial<Record<FeatureId, boolean>>;

/**
 * Coerce an arbitrary value to an Edition (unknown → undefined). The one
 * parser every surface uses (env, settings, tenant profile, auth policy);
 * `organisation`/`organization`/`business` are accepted spellings of `org`.
 */
export function parseEdition(value: unknown): Edition | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase();
  if (v === 'community') return 'community';
  if (v === 'org' || v === 'organisation' || v === 'organization' || v === 'business') return 'org';
  return undefined;
}

/**
 * Resolve the edition in one place: holon/tenant setting wins over the
 * deployment default (env), which wins over `community`.
 */
export function resolveEdition(input: {
  envDefault?: unknown;
  settings?: { edition?: unknown } | null;
}): Edition {
  return (
    parseEdition(input.settings?.edition) ??
    parseEdition(input.envDefault) ??
    DEFAULT_EDITION
  );
}

/** Keep only well-formed override entries for known, boolean-valued features. */
export function parseFeatureOverrides(value: unknown): FeatureOverrides {
  const out: FeatureOverrides = {};
  if (!value || typeof value !== 'object') return out;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (BY_ID[k] && typeof v === 'boolean') out[k as FeatureId] = v;
  }
  return out;
}

/** Is `feature` shown in `edition`, after honouring permitted admin overrides? */
export function featureEnabled(
  edition: Edition,
  feature: FeatureId,
  overrides?: FeatureOverrides | null,
): boolean {
  const def = BY_ID[feature];
  if (!def) return false;
  const override = overrides?.[feature];
  if (typeof override === 'boolean' && def.toggle[edition]) return override;
  return def.editions[edition];
}

/** All features enabled for an edition (+ overrides), in registry order. */
export function enabledFeatures(
  edition: Edition,
  overrides?: FeatureOverrides | null,
): FeatureId[] {
  return FEATURES.filter((d) => featureEnabled(edition, d.id, overrides)).map(
    (d) => d.id,
  );
}

/**
 * Map a UI surface id (kiosk tab, web route segment) to its feature. Surfaces
 * route through this so adding a tab means one line here, not scattered ifs.
 * Ids that are not listed are ungated (always shown).
 */
export const SURFACE_FEATURES: Readonly<Record<string, FeatureId>> = {
  // kiosk tabs
  tasks: 'tasks',
  calendar: 'calendar',
  library: 'library',
  checklists: 'checklists',
  roles: 'roles',
  status: 'leaderboards',
  flows: 'budgets',
  offers: 'offers',
  // web routes
  stock: 'inventory',
  sdgs: 'dna',
  dna: 'dna',
  navigator: 'hexScales',
  global: 'hexScales',
  map: 'hexScales',
  orbits: 'hexScales',
  // The on-chain editor; its read-only sibling `flows` is the budget view.
  flow: 'onchain',
  contracts: 'onchain',
  federation: 'federation',
  purchases: 'purchasing',
  vouchers: 'vouchers',
  admin: 'admin',
};

/** Is this UI surface (tab/route id) visible? Unlisted ids are visible. */
export function surfaceEnabled(
  edition: Edition,
  surface: string,
  overrides?: FeatureOverrides | null,
): boolean {
  const feature = SURFACE_FEATURES[surface];
  return feature ? featureEnabled(edition, feature, overrides) : true;
}
