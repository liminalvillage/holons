// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Seating: who a holon's split may name, and the link a seated holon needs.
 *
 * A holon placed on a ring is only read back when the federation record
 * names it (`toAllocationPartners`), so every write that seats one links it
 * first. The link carries no data and moves no value — what pays is the
 * ring, and that is the split's own rule (an admin's write, or a proposal
 * the admins passed).
 *
 * `seatableParty` reads what a person typed or pasted — a holon id, a key
 * (hex or npub), a Telegram id, or a Flows link to any of them — into the
 * id a split stores.
 *
 * A seat must not lead back: a holon whose own split — or one below it —
 * pays this one would send money round in a loop. `seatingLoop` finds such
 * a seat before it is written, and every write that seats a holon asks it.
 */

import { getFederationSnapshot } from '../federation/snapshot.js';
import { setFederationPartner } from '../federation/partners.js';
import { idKind, normalizeId } from '../identity/ids.js';
import { readZoneAssignments } from './settings.js';

export interface SeatableParty {
  id: string;
  /** How a split stores it: a holon among the zones, anyone else among the people. */
  kind: 'holon' | 'person';
}

const HEX64 = /^[0-9a-f]{64}$/;
const ID_MAX = 200;

/** What a typed or pasted party is, or null when it names nobody. */
export function seatableParty(input: unknown): SeatableParty | null {
  let raw = String(input ?? '').trim();
  if (!raw) return null;
  // A Flows link: the id is the segment after /h/ or /p/, or — on a link that
  // opens the app on a pot — what `?pot=` names.
  const link = /\/(h|p)\/([^/?#\s]+)/.exec(raw) ?? /[?&](pot)=([^&#\s]+)/.exec(raw);
  if (link) {
    try {
      raw = decodeURIComponent(link[2]);
    } catch {
      raw = link[2];
    }
  }
  const id = normalizeId(raw);
  if (!id || id.length > ID_MAX || /[\s/?#]/.test(id)) return null;
  // A malformed npub is not a holon id, and a secret key is nobody's id.
  if (/^(npub|nsec)1/i.test(id)) return null;
  if (HEX64.test(id) || /^\d+$/.test(id)) return { id, kind: 'person' };
  return idKind(id) === 'holon' ? { id, kind: 'holon' } : null;
}

/**
 * What was typed is a key or a link, read or not — never a name to give a
 * new holon. A holon id is neither: it is asked about as an id.
 */
export function isKeyOrLink(input: unknown): boolean {
  const text = String(input ?? '').trim();
  return /^(npub1|nsec1|https?:\/\/|www\.)/i.test(text) || HEX64.test(text.toLowerCase());
}

/** The `code` on the error a write throws when a seat would send money round. */
export const SPLIT_LOOP = 'split-loop';
/** How many holons the walk below a seat reads before it stops looking. */
const LOOP_WALK_MAX = 300;

/** The error for a seat that leads back to the holon seating it. */
export function splitLoopError(holon: string): Error & { code: string; holon: string } {
  return Object.assign(new Error(`${holon} already passes money to this holon: seating it would send money round in a loop`), {
    code: SPLIT_LOOP,
    holon,
  });
}

/**
 * The first of `seats` that would pay `holon` back — itself, or through the
 * holons its own split seats, as far down as they go — or null when none
 * does. Reads each split as stored; people cannot loop and are skipped. A
 * loop already there that does not pass through `holon` just ends the walk.
 */
export async function seatingLoop(holosphere: any, holon: string, seats: Iterable<string>): Promise<string | null> {
  const self = String(holon ?? '');
  const below = async (id: string): Promise<string[]> => {
    try {
      const settings = await holosphere.get(id, 'settings', id);
      return Object.entries(readZoneAssignments(settings))
        .filter(([, ring]) => Number(ring) >= 1)
        .map(([seat]) => seat);
    } catch {
      return [];
    }
  };
  let read = 0;
  for (const seat of new Set([...seats].map((id) => String(id ?? '')))) {
    if (!seat || seatableParty(seat)?.kind !== 'holon') continue;
    if (seat === self) return seat;
    const seen = new Set([seat]);
    let ring = [seat];
    while (ring.length && read < LOOP_WALK_MAX) {
      const next: string[] = [];
      for (const id of ring) {
        if (read++ >= LOOP_WALK_MAX) break;
        for (const under of await below(id)) {
          if (under === self) return seat;
          if (seen.has(under) || seatableParty(under)?.kind !== 'holon') continue;
          seen.add(under);
          next.push(under);
        }
      }
      ring = next;
    }
  }
  return null;
}

/**
 * Link each holon in `ids` that `holon`'s federation record does not name
 * yet. People need no link and are skipped, as is the holon itself.
 * Returns the ids linked by this call.
 */
export async function linkSeatedHolons(
  holosphere: any,
  holon: string,
  ids: Iterable<string>,
  names: Record<string, string> = {},
): Promise<string[]> {
  const self = String(holon ?? '');
  const wanted = [...new Set([...ids].map((id) => String(id ?? '')))].filter(
    (id) => id && id !== self && seatableParty(id)?.kind === 'holon',
  );
  if (!wanted.length) return [];
  let federated: string[] = [];
  try {
    federated = (await getFederationSnapshot(holosphere, self)).federated ?? [];
  } catch {
    federated = [];
  }
  const linked: string[] = [];
  for (const id of wanted) {
    if (federated.includes(id)) continue;
    const ok = await setFederationPartner(holosphere, self, id, {
      inbound: [],
      outbound: [],
      ...(names[id] ? { partnerName: names[id] } : {}),
    });
    if (!ok) throw new Error(`Could not link ${id} to the holon`);
    linked.push(id);
  }
  return linked;
}
