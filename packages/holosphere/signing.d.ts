// SPDX-License-Identifier: AGPL-3.0-or-later

/** The as-of-time authorization oracle folded from a holon's `_members` log. */
export interface MembershipTimeline {
  /** The trust anchor, or null when no genesis was found. */
  genesisPub: string | null;
  /** The event id of the genesis the fold anchors on (what a first chained op names), or null. */
  genesisId: string | null;
  isAuthorizedAt(pubkey: string, at: number): boolean;
  roleAt(pubkey: string, at: number): 'admin' | 'member' | null;
  /** The fine RBAC role (owner … viewer; see capabilities.js) held at `at`. The genesis key is the owner. */
  rankAt(pubkey: string, at: number): import('./capabilities.js').RbacRole | null;
  currentMembers(): Map<string, 'admin' | 'member'>;
  /** Everyone seated now → their rank. */
  currentRanks(): Map<string, import('./capabilities.js').RbacRole>;
  /** Everyone seated now → the key whose add seats them. The founder is seated by nobody. */
  seatedBy(): Map<string, string>;
  /**
   * Is an admin-only record `pubkey` signed in `lens`, dated `at`, void? True
   * when a removal or demotion of the key that looked through that lens
   * (`seen`) stands, is dated at or after the record, and does not have the
   * record's event id behind it (its `prev` chain).
   */
  voids(pubkey: string, at: number, eventId: string, lens: string): boolean;
}

/** A signed `_members` envelope (kind 30078; `content` is the JSON op). */
export interface MembershipEnvelope {
  id: string;
  pubkey: string;
  created_at: number;
  content: string;
  kind?: number;
  tags?: string[][];
  sig?: string;
}

/**
 * Fold `_members` envelopes into an as-of-time oracle. Genesis is pinned or
 * TOFU (earliest self-signed genesis); owners and ambassadors mutate membership
 * (an ambassador never an owner's seat), a manager only member/guest/viewer seats; a key
 * removed later keeps the writes it signed before. The log is chained (`e` tags
 * marked `prev`, a `seen` list on removals): an op a removed key dates before its
 * removal counts only if the removal had it behind it. Only the founder changes
 * the founder's seat.
 */
export function buildTimeline(events: MembershipEnvelope[], pinnedGenesis?: string | null): MembershipTimeline;

export const MEMBERSHIP_LENS: '_members';
export const SETTINGS_LENS: 'settings';
export { GUARDED_SETTINGS_FIELDS, GUARDED_LENSES } from './capabilities.js';
/** Is every record of this lens taken whole from admins' envelopes? */
export function isGuardedLens(lens: string): boolean;
export function createSigner(opts: Record<string, unknown>): any;
