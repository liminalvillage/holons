// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Which Pot a holon is in: the top of whoever seats it.
 *
 * A Pot is not a kind of record — it is a holon nothing seats, the root a
 * map is read from. So "the Pot this pot is in" is found by walking UP: the
 * holons whose split seats it, the holons that seat those, until one that
 * nobody seats. That top is what a link to the holon carries (`?pot=`), so
 * whoever follows it sees the holon inside its map — and it is the same
 * answer on every device, whatever map that device happens to be drawn from.
 *
 * Who is above is not stored on the holon. Candidates come from its
 * federation record (a write that seats a holon links the two, and the link
 * is mirrored — `linkSeatedHolons`), plus any the caller already knows of
 * (`alsoAbove`: the map on screen). A candidate counts only when its own
 * split really places the holon on a ring — its admins' word, not the
 * list's — so a partner that is merely federated, or a hint that is wrong,
 * is not above.
 *
 * That record names a holon's seats as much as its seaters (the link runs
 * both ways), and a fund may seat hundreds. So the holons it seats itself
 * are passed over — they are below — and asked only when nobody else seats
 * it, a few of them (`LOOP_SEATS_ASKED`): that is the loop another client
 * may have written, where the way up leads through one's own seat.
 *
 * The rule when there is more than one top (a pot seated by two funds of
 * two Pots, or straight by two Pots):
 *   1. `prefer` — the Pot the asker's own map is read from — when it is one
 *      of the tops;
 *   2. else the nearest top (fewest seats between), and among equals the
 *      lowest id in plain string order.
 * So two admins of the same pot get the same Pot unless each of them is
 * looking at a different one of the Pots above it.
 *
 * A holon nothing seats is its own Pot. Loops other clients wrote are walked
 * once; a holon that is only ever seated in a circle has no top and stands
 * alone. The walk is bounded (`maxHolons`): where it stops, the highest
 * holon reached stands for the top and `truncated` says so. It is quiet
 * about what has not arrived — an unread split seats nobody yet.
 */

import { defaultUpstreams } from './inbound.js';
import { seatableParty } from './seating.js';
import { readZoneAssignments } from './settings.js';

export const DEFAULT_POT_ABOVE_HOLONS = 40;
/** How many of a holon's own seats are asked whether they seat it back, when nobody else does. */
const LOOP_SEATS_ASKED = 24;

export interface PotAboveOptions {
  /** The Pot the asker's map is read from: chosen when it is one of the tops above. */
  prefer?: string | null;
  /** Holons the caller knows might seat `id` (the map on screen). Checked like any other candidate. */
  alsoAbove?: (id: string) => Iterable<string> | Promise<Iterable<string>>;
  /** Who might seat `id`. Default: its federation partners and the holons it keeps (`defaultUpstreams`). */
  upstreamsOf?: (id: string) => Promise<string[]>;
  /** How many holons the walk asks "who seats you" before it stops. */
  maxHolons?: number;
}

export interface PotAbove {
  /** The Pot the holon is in; the holon itself when nothing seats it. */
  pot: string;
  /** Every top above the holon, nearest first, then by id. Empty when it is its own. */
  tops: string[];
  /** The walk reached its bound before the top. */
  truncated: boolean;
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The Pot `holonId` is in, and every top above it. */
export async function potAbove(holosphere: any, holonId: string, opts: PotAboveOptions = {}): Promise<PotAbove> {
  const self = String(holonId ?? '').trim();
  const out: PotAbove = { pot: self, tops: [], truncated: false };
  if (!holosphere || !self) return out;
  const maxHolons = Math.max(1, Math.floor(opts.maxHolons ?? DEFAULT_POT_ABOVE_HOLONS));
  const upstreamsOf = opts.upstreamsOf ?? ((id: string) => defaultUpstreams(holosphere, id));

  // Holon → the holons its split places on a ring, read once.
  const seated = new Map<string, Promise<Set<string>>>();
  const seatsOf = (id: string): Promise<Set<string>> => {
    let found = seated.get(id);
    if (!found) {
      found = (async () => {
        try {
          const settings = await holosphere.get(id, 'settings', id);
          return new Set(
            Object.entries(readZoneAssignments(settings))
              .filter(([, ring]) => Number(ring) >= 1)
              .map(([seat]) => seat),
          );
        } catch {
          return new Set<string>();
        }
      })();
      seated.set(id, found);
    }
    return found;
  };

  /** The holons that really seat `id`, in id order. */
  const seatersOf = async (id: string): Promise<string[]> => {
    const candidates = new Set<string>();
    try {
      for (const c of await upstreamsOf(id)) candidates.add(String(c ?? ''));
    } catch {
      // No record of partners: only the hints, if any.
    }
    try {
      for (const c of (await opts.alsoAbove?.(id)) ?? []) candidates.add(String(c ?? ''));
    } catch {
      // A hint that cannot be read is no hint.
    }
    const holons = [...candidates].filter((c) => c && c !== id && seatableParty(c)?.kind === 'holon').sort(byId);
    const seating = async (asked: string[]): Promise<string[]> => {
      const seats = await Promise.all(asked.map((c) => seatsOf(c)));
      return asked.filter((_, i) => seats[i].has(id));
    };
    // Its own seats are below it: asked last, and only a few of them.
    const below = await seatsOf(id);
    const found = await seating(holons.filter((c) => !below.has(c)));
    return found.length ? found : seating(holons.filter((c) => below.has(c)).slice(0, LOOP_SEATS_ASKED));
  };

  const tops: Array<{ id: string; hops: number }> = [];
  const seen = new Set([self]);
  let ring = [self];
  let asked = 0;
  for (let hops = 0; ring.length; hops++) {
    const next: string[] = [];
    for (const id of ring) {
      if (asked >= maxHolons) {
        // Out of reads: this is as high as the walk got.
        out.truncated = true;
        if (id !== self) tops.push({ id, hops });
        continue;
      }
      asked++;
      const above = await seatersOf(id);
      if (!above.length) {
        if (id !== self) tops.push({ id, hops });
        continue;
      }
      // Seated only by holons already walked: a loop, not a top.
      for (const up of above) {
        if (seen.has(up)) continue;
        seen.add(up);
        next.push(up);
      }
    }
    ring = next.sort(byId);
  }

  tops.sort((a, b) => a.hops - b.hops || byId(a.id, b.id));
  out.tops = tops.map((t) => t.id);
  const prefer = String(opts.prefer ?? '').trim();
  out.pot = prefer && out.tops.includes(prefer) ? prefer : (out.tops[0] ?? self);
  return out;
}
