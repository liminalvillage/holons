// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Seating a key in a holon's `_members` log at an RBAC rank — the one write
 * every org surface goes through.
 *
 * The fold decides on read whether a seat change counts (`maySeat`: owners
 * anything, admins anything but an owner seat, managers only member / guest
 * / viewer seats). This module asks the same rule BEFORE signing, so a person
 * is told "you cannot" instead of saving into silence.
 */

import type { HoloSphere } from 'holosphere';
import { maySeat } from 'holosphere/capabilities.js';
import { membersGenesis } from 'holosphere/authority.js';
import { nextMembersAt } from '../protocol/membership.js';
import { sync as syncPrivacy } from '../privacy/audience.js';
import type { RbacRole } from './types.js';

type AuthorityHost = HoloSphere & { _readAuthority?: { invalidate(holon?: string): void } };

/**
 * A seat change moves the holon's sealed scopes with it: a new member gets
 * every key this instance manages, a removed one loses them (the same rule
 * `@holons/core/holons` applies to community rosters). Fire-and-forget — the
 * seat is done; the keys follow as the relay allows.
 */
function afterSeatChange(hs: HoloSphere, holon: string): void {
  syncPrivacy(hs, holon).catch((e) => console.warn('[org] privacy sync after seat change failed:', (e as Error)?.message));
}

/** Every seat in a holon → its rank (lowercase keys). */
export async function seatsOf(hs: HoloSphere, holon: string): Promise<Map<string, RbacRole>> {
  const out = new Map<string, RbacRole>();
  for (const [k, r] of await hs.getMemberRanks(holon)) out.set(String(k).toLowerCase(), r as RbacRole);
  return out;
}

/**
 * The founder's seat is the founder's own: the fold ignores anyone else's op
 * about it (an admin's, another owner's), so say so before signing one.
 */
function whyNotFounderSeat(hs: HoloSphere, holon: string, target: string, me: string): string | null {
  const store = (hs as HoloSphere & { store?: unknown }).store;
  if (!store) return null;
  let founder: string | null = null;
  try { founder = membersGenesis(store as never, String(holon)); } catch { founder = null; }
  return founder && founder.toLowerCase() === target && me !== target ? 'Only the founder changes the founder\'s seat.' : null;
}

/** Why this key may not make that seat change, or null when it may. */
export function whyNotSeat(myRank: RbacRole | null | undefined, targetRank: RbacRole | null | undefined, newRank: RbacRole | null): string | null {
  if (maySeat(myRank ?? undefined, targetRank, newRank)) return null;
  if (!myRank) return 'You are not seated here.';
  if (targetRank === 'owner' || newRank === 'owner') return 'Only an owner can seat or unseat an owner.';
  if (myRank === 'manager') return 'A manager can only seat members, guests and viewers.';
  return `Your role (${myRank}) cannot change seats here.`;
}

/**
 * Seat `pubkey` at `rank` in `holon` (or re-rank it). A no-op when it
 * already holds that rank. Throws when this key's rank would not count for
 * the change. Returns whether anything was signed.
 */
export async function seatKey(hs: HoloSphere, holon: string, pubkey: string, rank: RbacRole): Promise<boolean> {
  const key = String(pubkey).toLowerCase();
  const me = String(hs.currentPubkey ?? '').toLowerCase();
  const seats = await seatsOf(hs, holon);
  const have = seats.get(key);
  if (have === rank) return false;
  const why = whyNotFounderSeat(hs, holon, key, me) ?? whyNotSeat(seats.get(me), have, rank);
  if (why) throw new Error(`seatKey: ${why}`);
  const at = await nextMembersAt(hs, holon);
  // Ops fold by (time, id): a re-rank is a remove then an add one second later.
  if (have) await hs.removeMember(holon, key, { at });
  await hs.addMember(holon, key, rank, { at: have ? at + 1 : at });
  (hs as AuthorityHost)._readAuthority?.invalidate?.(holon);
  afterSeatChange(hs, holon);
  return true;
}

/** Unseat `pubkey` from `holon`. A no-op when it is not seated. Throws when this key's rank would not count. */
export async function unseatKey(hs: HoloSphere, holon: string, pubkey: string): Promise<boolean> {
  const key = String(pubkey).toLowerCase();
  const me = String(hs.currentPubkey ?? '').toLowerCase();
  const seats = await seatsOf(hs, holon);
  const have = seats.get(key);
  if (!have) return false;
  const why = whyNotFounderSeat(hs, holon, key, me) ?? whyNotSeat(seats.get(me), have, null);
  if (why) throw new Error(`unseatKey: ${why}`);
  await hs.removeMember(holon, key, { at: await nextMembersAt(hs, holon) });
  (hs as AuthorityHost)._readAuthority?.invalidate?.(holon);
  afterSeatChange(hs, holon);
  return true;
}

