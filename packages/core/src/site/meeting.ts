// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A meeting place: a name that sites put in `settings.site.meeting` to find
// each other (a workshop, a fair, a network that has not linked up yet).
//
// Naming it is an ambassador's signed word, and says two things: show our
// public records to whoever names it too, and show us theirs. So two sites
// at one place have both agreed, as two halves of a federation link would,
// and nobody has to link anyone; leaving is clearing the field.
//
// The registry (`attachRegistry`) lists who names a place. Anyone can write
// there, so it only says where to look, and nothing else of it is repeated:
// what counts is the holon's own settings, read here for each.

import type { HoloSphere } from 'holosphere';
import { caughtUp, writeAcceptance } from '../holosphere/authority.js';
import { HOLONS_REGISTRY_TABLE, type HolonRegistryEntry } from '../holosphere/registry.js';
import { cleanName, isPlaceholderName, shortId } from '../identity/ids.js';
import { readHolonSettings } from '../settings/persistence.js';
import { meetingName, normalizeSiteSettings } from './settings.js';
import type { SiteIdentity } from './types.js';

/** Sites one place is read for: anyone can list a holon, so there is an end to it. */
const MEETING_LIMIT = 300;
const AT_ONCE = 8;
const POLL_MS = 200;

export interface SitesAtOptions {
  /** Bound on the relay catch-up of the list (default 8 s). */
  catchUpMs?: number;
}

/** Who is at a meeting place, by name. Throws when the relays do not answer in time. */
export async function sitesAt(hs: HoloSphere, meeting: string, opts: SitesAtOptions = {}): Promise<SiteIdentity[]> {
  const place = meetingName(meeting);
  if (!place) throw new Error('A meeting place is named with 3 to 64 lowercase letters, digits and dashes.');
  const until = Date.now() + (opts.catchUpMs ?? 8000);
  let rows: HolonRegistryEntry[];
  for (;;) {
    rows = ((await hs.getAllGlobal(HOLONS_REGISTRY_TABLE)) ?? []) as HolonRegistryEntry[];
    if (caughtUp(hs, null as unknown as string, HOLONS_REGISTRY_TABLE)) break;
    if (Date.now() >= until) throw new Error(`the relays did not say who is at ${place}`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  const listed = rows.filter((r) => r && typeof r.id === 'string' && meetingName(r.meeting) === place).slice(0, MEETING_LIMIT);

  const met: SiteIdentity[] = [];
  const queue = [...listed];
  const check = async (row: HolonRegistryEntry): Promise<void> => {
    if ((await writeAcceptance(hs, row.id)).status === 'open') return; // nobody speaks for it
    const settings = await readHolonSettings(hs, row.id);
    const site = normalizeSiteSettings(settings);
    if (site.meeting !== place) return;
    const said = cleanName(settings?.name) ?? '';
    const name = said && !isPlaceholderName(said, row.id) ? said : shortId(row.id) || row.id;
    met.push({ holon: row.id, name, ...site });
  };
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let row = queue.shift(); row; row = queue.shift()) await check(row).catch(() => undefined);
    }),
  );
  return met.sort((a, b) => a.name.localeCompare(b.name) || a.holon.localeCompare(b.holon));
}
