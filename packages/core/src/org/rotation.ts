// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Per-user key rotation in an organization: the re-seat step.
 *
 * The tenant signer (`@holons/signer`) rotates one person's key: it mints a
 * new random key and has the OLD key sign a rotation proof naming the new
 * one (`@holons/core/auth` `keyRotationTemplate`). This module turns that
 * proof into seats: where the old key holds a rank, the new key gets the
 * same rank and the old seat is removed, written by a key whose rank may
 * make the change (an owner or admin, or the org's server key). Membership
 * is as-of-time, so nothing the old key signed while seated stops counting.
 */

import type { HoloSphere } from 'holosphere';
import type { Event } from 'nostr-tools/pure';
import { verifyKeyRotationProof } from '../auth/signer.js';
import { seatKey, seatsOf, unseatKey } from './seats.js';
import type { RbacRole } from './types.js';

export interface ReseatResult {
  holon: string;
  moved: boolean;
  rank?: RbacRole;
  from?: string;
  to?: string;
  reason?: string;
}

type MembershipHost = HoloSphere & {
  _signer?: { resolveMembership(hs: HoloSphere, holon: string): Promise<{ genesisPub: string | null }> };
};

/**
 * Move the old key's seat in `holon` to its successor. Throws when the proof
 * is invalid or this key may not make the change; returns `moved: false`
 * with a reason when there is nothing to move. The genesis key stays the
 * holon's anchor (the fold counts it at every instant), so for a founder
 * only the successor's seat is added.
 */
export async function reseatRotatedKey(hs: HoloSphere, holon: string, proof: Event): Promise<ReseatResult> {
  const p = verifyKeyRotationProof(proof);
  if (!p) throw new Error('reseatRotatedKey: not a valid key-rotation proof');
  const seats = await seatsOf(hs, holon);
  const rank = seats.get(p.from);
  if (!rank) return { holon, moved: false, from: p.from, to: p.to, reason: 'the old key holds no seat here' };
  await seatKey(hs, holon, p.to, rank);
  const timeline = await (hs as MembershipHost)._signer?.resolveMembership(hs, holon);
  if (timeline?.genesisPub !== p.from) await unseatKey(hs, holon, p.from);
  return { holon, moved: true, rank, from: p.from, to: p.to };
}

/** `reseatRotatedKey` over several holons; one failure does not stop the rest. */
export async function reseatRotatedKeyEverywhere(
  hs: HoloSphere,
  holons: readonly string[],
  proof: Event,
): Promise<ReseatResult[]> {
  const out: ReseatResult[] = [];
  for (const holon of holons) {
    try {
      out.push(await reseatRotatedKey(hs, holon, proof));
    } catch (e) {
      out.push({ holon, moved: false, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
