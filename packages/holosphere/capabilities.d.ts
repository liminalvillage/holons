// SPDX-License-Identifier: AGPL-3.0-or-later
/** Every role a holon knows, strongest first (community holons use only the wire roles). */
export const ROLES: readonly ['owner', 'admin', 'manager', 'member', 'guest', 'viewer'];
export type RbacRole = (typeof ROLES)[number];
/** The two roles the `_members` wire folds. The stored value `admin` is the ambassador role. */
export const WIRE_ROLES: readonly ['admin', 'member'];
export type WireRole = (typeof WIRE_ROLES)[number];
/** Action → the weakest role whose signature counts for it. */
export const CAPABILITIES: Readonly<{
  read: 'viewer';
  'content.comment': 'guest';
  content: 'member';
  'settings.guarded': 'admin';
  members: 'admin';
  federation: 'admin';
  policy: 'admin';
  dna: 'admin';
  'privacy.lock': 'member';
  'privacy.override': 'admin';
  'library.manage': 'admin';
  moderation: 'admin';
  'team.members': 'manager';
  'team.settings': 'manager';
  'org.teams': 'admin';
  'org.divisions': 'admin';
  'org.invites': 'admin';
  'org.settings': 'admin';
  'org.billing': 'owner';
  'org.ownership': 'owner';
}>;
export type Capability = keyof typeof CAPABILITIES;
/** Which edition's defaults apply: `org` (the Business edition) denies unknown actions. */
export interface CapabilityOptions {
  edition?: 'community' | 'org' | string;
}
/** Settings fields that come from an ambassador's envelope under an authorized read. */
export const GUARDED_SETTINGS_FIELDS: readonly string[];
/** Lenses whose records come whole from an ambassador's envelope under an authorized read. */
export const GUARDED_LENSES: readonly string[];
/** Global tables whose records belong to the holon named by their id (ambassador-signed). */
export const HOLON_OWNED_GLOBAL_TABLES: readonly string[];
/** Is `role` one of ROLES? */
export function isRole(role: unknown): role is RbacRole;
/** The coarse wire role a rank folds to: owner/admin → admin, the rest → member. */
export function wireRole(role: unknown): WireRole | null;
/** Is `role` at least as strong as `min`? */
export function roleAtLeast(role: unknown, min: RbacRole): boolean;
/** The stronger of two roles. */
export function strongerRole(a: RbacRole | null | undefined, b: RbacRole | null | undefined): RbacRole | null;
/** The weakest role an action needs; unknown actions need an ambassador (community) or nobody (org: null). */
export function requiredRole(action: string, opts?: CapabilityOptions): RbacRole | null;
/** Does `role` satisfy `action`? */
export function roleSatisfies(role: RbacRole | null | undefined, action: string, opts?: CapabilityOptions): boolean;
/** The rank a `_members` add op seats (its `rank` when consistent with the coarse role). */
export function seatRank(rank: unknown, coarse: WireRole): RbacRole;
/** May a key of `authorRank` change a seat of `targetRank` (undefined = unseated, null = genesis) to `newRank` (null = remove)? */
export function maySeat(authorRank: RbacRole | null | undefined, targetRank: RbacRole | null | undefined, newRank: RbacRole | null): boolean;
/** The genesis rule (genesis.js): may a key found a holon? Every role descends from that founder. */
export { mayFound, holonIdClass } from './genesis.js';
