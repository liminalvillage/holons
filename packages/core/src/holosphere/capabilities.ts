// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Who may do what in a holon — the ONE table, as every surface reads it.
 *
 * The table itself lives in `holosphere/capabilities.js`, because the data
 * layer enforces it (the signer on settings and the federation table, the
 * privacy layer on the vault, the `_members` fold on seats). Core re-exports
 * it and adds the one question a UI, the bot or MCP asks before a write:
 * `may(standing, action)` — would this key's signature count for that?
 *
 *   member  content, ordinary settings fields, making a scope private
 *   ambassador   seating keys, the guarded settings fields (money, trust, the
 *           value equation), the holon's DNA (`dna`: the GUARDED_LENSES),
 *           the rules of a log, the federation record, overriding a
 *           member's vault, another member's library booking
 *
 * An organization (Business edition, `@holons/core/org`) uses the full
 * ladder — owner, admin (ambassador), manager, member, guest, viewer — and
 * scopes a manager to their team; `@holons/core/org` resolves the effective
 * rank and asks this same `may()`.
 *
 * Nothing is refused at write time. A write whose signer lacks the role is
 * recorded on the relays and ignored by every reader — so surfaces grey the
 * control out and say why, instead of letting a person save into silence.
 */

import {
  CAPABILITIES,
  GUARDED_LENSES,
  GUARDED_SETTINGS_FIELDS,
  HOLON_OWNED_GLOBAL_TABLES,
  ROLES,
  WIRE_ROLES,
  isRole,
  maySeat,
  requiredRole,
  roleAtLeast,
  roleSatisfies,
  strongerRole,
  wireRole,
  type Capability,
  type CapabilityOptions,
  type RbacRole,
} from 'holosphere/capabilities.js';
import type { WriteStanding } from './authority.js';

export {
  CAPABILITIES,
  GUARDED_LENSES,
  GUARDED_SETTINGS_FIELDS,
  HOLON_OWNED_GLOBAL_TABLES,
  ROLES,
  WIRE_ROLES,
  isRole,
  maySeat,
  requiredRole,
  roleAtLeast,
  strongerRole,
  wireRole,
  type Capability,
  type CapabilityOptions,
  type RbacRole,
};

/**
 * Would a key with this standing (or bare role) count for `action`?
 * An open holon (nobody defined) allows everything; a held key nothing.
 * A standing's `rank` (owner … viewer) is weighed when the log carries one,
 * its coarse `role` otherwise. `opts.edition: 'org'` denies actions the
 * table does not name.
 */
export function may(standing: WriteStanding | RbacRole | null | undefined, action: Capability, opts?: CapabilityOptions): boolean {
  if (standing && typeof standing === 'object') {
    if (standing.status === 'open') return true;
    if (standing.status === 'held') return false;
    return roleSatisfies(standing.rank ?? standing.role, action, opts);
  }
  return roleSatisfies(standing ?? null, action, opts);
}

const ROLE_NOUN: Record<RbacRole, string> = {
  owner: 'an owner',
  admin: 'an ambassador',
  manager: 'a manager',
  member: 'a member',
  guest: 'a guest',
  viewer: 'a viewer',
};

/**
 * One sentence a surface shows beside a greyed-out control: why this key's
 * write would not count here. Null when it would.
 */
export function whyNot(standing: WriteStanding | null | undefined, action: Capability, opts?: CapabilityOptions): string | null {
  if (!standing) return 'Sign in with a key first.';
  if (may(standing, action, opts)) return null;
  if (standing.status === 'held') return 'Your key is not linked to this holon yet, so your changes would not count.';
  const need = requiredRole(action, opts);
  if (!need) return 'Nobody can do this here.';
  if (need === 'admin') return 'Only an ambassador of this holon can change this; your change would be recorded but not counted.';
  if (need === 'owner') return 'Only an owner can change this; your change would be recorded but not counted.';
  if (need === 'member') return 'Only a member of this holon can change this.';
  return `Only ${ROLE_NOUN[need]} or above can do this here.`;
}
