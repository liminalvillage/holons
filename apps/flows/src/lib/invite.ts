// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Pot a pot's invite link carries. Which Pot a pot is in is core's rule
// (`potAbove`: up through whoever seats it to the top; under several tops
// the Pot on screen when it is one of them, else the nearest, then the
// lowest id). This only asks it — with the map on screen as a hint for who
// might be above — and remembers the answer for the visit, so a card shows
// its whole link at once the second time.
//
// "The Pot on screen", not this device's home Pot: an admin looking at
// their pot inside a Pot a link led them to sends the link for the Pot
// they are looking at. The answers are kept per Pot on screen for the same
// reason.

import { potAbove, seatersOf } from "@holons/core/flows";
import { get } from "svelte/store";
import { index, potId } from "./graph";
import { getHolosphere } from "./holosphere";

/** An answer younger than this is not asked for again. */
const FRESH_MS = 15_000;

const known = new Map<string, { pot: string; at: number }>();
const asking = new Map<string, Promise<string>>();
const slot = (holon: string) => `${potId}\n${holon}`;

/** The Pot `holon` is in as last answered this visit; '' when not asked yet. */
export function potOfKnown(holon: string): string {
  return known.get(slot(holon))?.pot ?? "";
}

/**
 * The Pot `holon` is in: itself when nothing seats it. Quiet — a store that
 * cannot be read answers what was known before, else the holon itself.
 */
export function potOf(holon: string): Promise<string> {
  const id = String(holon ?? "").trim();
  if (!id) return Promise.resolve("");
  const key = slot(id);
  const had = known.get(key);
  if (had && Date.now() - had.at < FRESH_MS) return Promise.resolve(had.pot);
  const running = asking.get(key);
  if (running) return running;
  const ask = (async () => {
    try {
      const hs = await getHolosphere();
      const found = await potAbove(hs, id, {
        prefer: potId,
        alsoAbove: (at) => {
          const map = get(index);
          return map ? seatersOf(map, at).map((s) => s.holon) : [];
        },
      });
      known.set(key, { pot: found.pot, at: Date.now() });
      return found.pot;
    } catch {
      return had?.pot ?? id;
    } finally {
      asking.delete(key);
    }
  })();
  asking.set(key, ask);
  return ask;
}
