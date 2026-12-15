// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Who may do what in a holon — ONE table.
//
// Nothing is refused at write time: relays take every signed event. What a
// write is worth is decided on READ, by everyone, with the same rule: a
// holon's ambassadors and members come from its signed `_members` log (or its
// anchored records), and this table says which role an action needs.
//
//   member      content and the ordinary settings fields; making a scope
//               private (the locker owns its vault)
//   ambassador  the trust decisions: who is seated, the money and trust fields
//               of settings, the holon's DNA (the `genes` lens), the rules of
//               a log, the federation record (which partners, which lenses
//               flow), overriding a member's vault, and returning or moving
//               another member's library booking
//
// Every role descends from the holon's founder, and who may found a holon
// is not a role: it is the genesis rule (genesis.js, re-exported here as
// `mayFound`) — the id names its founder (a pubkey holon, a self-certifying
// `holon_` id), a Telegram id its bot keys, and any other id is pinned by
// each reader on first use. The `_members` fold below only ever sees the
// genesis that rule admits.
//
// A holon nobody speaks for (no log, no anchored records, an H3 cell) is
// open: every claim shows and nothing here applies. The signer reads this
// table for settings, the guarded lenses and the federation table, the
// privacy layer for the
// vault, core re-exports it for every surface to grey out what would not
// count.

import { mayFound, holonIdClass } from './genesis.js';
export { mayFound, holonIdClass };

/**
 * The roles a holon knows, strongest first.
 *
 * A community holon only ever uses the two WIRE roles: `admin` (the
 * ambassador; the stored value is kept for existing signed logs) and
 * `member`. An organization (the Business edition, `@holons/core/org`) uses
 * the full ladder:
 *
 *   owner    the organization's legal holder: billing, transferring or
 *            closing it, seating or unseating other owners
 *   admin    everything else an ambassador does
 *   manager  runs a team: seats and unseats its members, edits its settings
 *            (team-scoped: a manager of team X — see core/org)
 *   member   content
 *   guest    comments and their own records, in the teams they are invited to
 *   viewer   reads only
 *
 * On the `_members` wire every seat carries the coarse `role` an older reader
 * folds (`wireRole`: owner/admin → admin, the rest → member) and, when it is
 * finer than that, a `rank`. Old readers therefore see an owner as an
 * ambassador and a viewer as a member; new readers see the rank.
 */
export const ROLES = Object.freeze(['owner', 'admin', 'manager', 'member', 'guest', 'viewer']);

/** The two roles the `_members` wire folds (and every community holon uses). */
export const WIRE_ROLES = Object.freeze(['admin', 'member']);

/** Strength of each role: lower is stronger. */
const STRENGTH = Object.freeze(Object.fromEntries(ROLES.map((r, i) => [r, i])));

/** Is `role` one of ROLES? */
export function isRole(role) {
  return typeof role === 'string' && Object.prototype.hasOwnProperty.call(STRENGTH, role);
}

/** The coarse wire role a rank folds to: owner/admin → admin, the rest → member; null for anything else. */
export function wireRole(role) {
  if (!isRole(role)) return null;
  return STRENGTH[role] <= STRENGTH.admin ? 'admin' : 'member';
}

/** Is `role` at least as strong as `min`? Unknown roles never are. */
export function roleAtLeast(role, min) {
  return isRole(role) && isRole(min) && STRENGTH[role] <= STRENGTH[min];
}

/** The stronger of two roles (null-safe). */
export function strongerRole(a, b) {
  if (!isRole(a)) return isRole(b) ? b : null;
  if (!isRole(b)) return a;
  return STRENGTH[a] <= STRENGTH[b] ? a : b;
}

const MANAGED_RANKS = Object.freeze(['member', 'guest', 'viewer']);

/**
 * The rank a `_members` add op seats: its `rank` when that is a known role
 * consistent with the coarse `role` (owner/admin ride on `admin`, the rest on
 * `member`), else the coarse role itself — so every op an older client wrote
 * reads as exactly what it always meant.
 */
export function seatRank(rank, coarse) {
  return isRole(rank) && wireRole(rank) === coarse ? rank : coarse;
}

/**
 * Who may change a seat in a `_members` log — the fold's ONE rule:
 *   owner    anything
 *   admin    anything but an owner seat (seating one, or touching one)
 *   manager  only member / guest / viewer seats, onto those ranks
 * `targetRank` is the seat's current rank (undefined when unseated, null for
 * the genesis key: only the founder changes that seat, and the fold checks
 * that it IS the founder — this rule sees ranks, not keys); `newRank` is null
 * for a removal. A community log knows only admin and member, so this is the
 * historical "only ambassadors mutate membership" rule there.
 */
export function maySeat(authorRank, targetRank, newRank) {
  if (authorRank === 'owner') return true;
  if (authorRank === 'admin') return targetRank !== 'owner' && targetRank !== null && newRank !== 'owner';
  if (authorRank === 'manager') {
    return (targetRank === undefined || MANAGED_RANKS.includes(targetRank)) && (newRank === null || MANAGED_RANKS.includes(newRank));
  }
  return false;
}

/** Action → the weakest role whose signature counts for it. */
export const CAPABILITIES = Object.freeze({
  /** Reading a holon's lenses (sealed scopes included, once granted). */
  read: 'viewer',
  /** Comments, reactions and a guest's own records. */
  'content.comment': 'guest',
  /** Tasks, events, library, stock… and every settings field not guarded. */
  content: 'member',
  /** The settings fields in GUARDED_SETTINGS_FIELDS. */
  'settings.guarded': 'admin',
  /** Seating and unseating keys in the `_members` log. */
  members: 'admin',
  /** The federation record: partners, and which lenses flow each way. */
  federation: 'admin',
  /** A log's rule (`_policy`). */
  policy: 'admin',
  /** The holon's DNA: every record of the lenses in GUARDED_LENSES. */
  dna: 'admin',
  /** Making a lens or a card private. The locker owns the vault. */
  'privacy.lock': 'member',
  /** Unlocking or taking over a scope another key locked. */
  'privacy.override': 'admin',
  /**
   * Returning, rescheduling or cancelling SOMEONE ELSE'S library booking —
   * the borrower who forgot to press Return. Their own booking needs only
   * `content`.
   */
  'library.manage': 'admin',
  /**
   * Answering a report about content in the holon (@holons/core/moderation):
   * dismissing it, removing the content, unseating its author. Filing a
   * report needs no role at all — anyone who can see a card may flag it.
   */
  moderation: 'admin',
  // ── Organizations (Business edition, core/org) ──
  /** Seating, re-roling and unseating keys in ONE team (team-scoped). */
  'team.members': 'manager',
  /** A team's name, lead and settings (team-scoped). */
  'team.settings': 'manager',
  /** Creating, moving and archiving teams. */
  'org.teams': 'admin',
  /**
   * Creating a division (a federated organization under this one) and
   * linking or unlinking it. The division runs itself: its own people,
   * invites and modules are decided in its own `_members` log.
   */
  'org.divisions': 'admin',
  /** Sending and revoking invites (a manager invites into their own team). */
  'org.invites': 'admin',
  /** The organization record: name, slug, modules, defaults. */
  'org.settings': 'admin',
  /** Plan, billing and entitlements. */
  'org.billing': 'owner',
  /** Seating or unseating an owner; transferring or closing the organization. */
  'org.ownership': 'owner',
});

/**
 * Settings fields that decide money and trust: who the holon's key and ambassador
 * are, which keys it trusts, who vouches for identities, how value is
 * scored and the pot split, and where it is paid. Under an authorized read
 * these come from the newest envelope an AMBASSADOR (as of its time) signed —
 * never from a plain member's, whose settings write still counts for every
 * other field. Without this a member could seat themselves as ambassador, weigh
 * the equation or the split in their favour, or point the payout at their
 * own wallet, since the lens is last-writer-wins. `onboarding` is the path
 * a newcomer walks before their key is linked: a member who could rewrite it
 * could wave anyone in.
 */
export const GUARDED_SETTINGS_FIELDS = Object.freeze([
  'holonPubkey', 'admin', 'nostrTrustedPubkeys', 'identityProviders',
  'valueEquation', 'equation',
  'allocation', 'pot', 'payout', 'bundle', 'treasury',
  'onboarding',
  // An organization's record and team tree (core/org): only an ambassador
  // (owner or admin) decides its name, plan, modules and structure.
  'organization', 'orgTeams',
  // The edition switch and its per-holon module toggles (core/edition): which
  // product a holon runs is an ambassador's call, never a member's.
  'edition', 'features',
  // What the holon lets out of its knowledge to federation partners, and how
  // far it travels: what leaves the group is an ambassador's call, like the
  // federation link itself.
  'brain',
  // The holon's public website and the key that speaks for it there
  // (core/site): a member who could rewrite it could send visitors, and
  // other organizations' agents, to themselves.
  'site',
]);

/**
 * Lenses whose records are an admin's WHOLE: under an authorized read each
 * record is the one the newest envelope signed by an admin (as of its time)
 * claims, and nothing else — no member's write, no vouched pointer or
 * federated copy, not even an admin's hologram. With no such envelope the
 * record is absent. `genes` is the holon's DNA: its terms decide who may
 * join, so a member who could rewrite them could wave anyone in.
 */
export const GUARDED_LENSES = Object.freeze(['genes']);

/**
 * Global tables whose records belong to the holon named by their id: such a
 * record counts only from an ambassador of that holon.
 */
export const HOLON_OWNED_GLOBAL_TABLES = Object.freeze(['federation']);

/**
 * The weakest role an action needs. An unknown action needs an ambassador in
 * a community holon (the historical default, unchanged); under
 * `{ edition: 'org' }` it is DENIED — null, which no role satisfies — so
 * a capability nobody put in the table can never be exercised by accident.
 */
export function requiredRole(action, opts) {
  const need = Object.prototype.hasOwnProperty.call(CAPABILITIES, action) ? CAPABILITIES[action] : undefined;
  if (need) return need;
  return opts && opts.edition === 'org' ? null : 'admin';
}

/** Does `role` (any of ROLES, or null) satisfy `action`? */
export function roleSatisfies(role, action, opts) {
  const need = requiredRole(action, opts);
  return need !== null && roleAtLeast(role, need);
}

export default { mayFound, holonIdClass, ROLES, WIRE_ROLES, CAPABILITIES, GUARDED_SETTINGS_FIELDS, GUARDED_LENSES, HOLON_OWNED_GLOBAL_TABLES, requiredRole, roleSatisfies, isRole, wireRole, roleAtLeast, strongerRole, seatRank, maySeat };
