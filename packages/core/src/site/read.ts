// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reading a holon's public website from a HoloSphere instance.
//
// The instance must be a stranger's: enforced reads, and a key with no seat
// in the holon or in a partner. A seated key may hold the vault that opens
// sealed records, and an opened record looks like any other — it would end
// up on a public page. `readHolonSite` refuses such an instance.

import type { HoloSphere } from 'holosphere';
import { HolonFrontUnreachable, readHolonFront } from '../dna/front.js';
import { counterpartConfig } from '../federation/requests.js';
import { getFederationSnapshot } from '../federation/snapshot.js';
import { caughtUp, writeAcceptance } from '../holosphere/authority.js';
import { cleanName, isPlaceholderName, shortId } from '../identity/ids.js';
import { OFFER_RECORD_LENS } from '../offers/types.js';
import { readHolonSettings } from '../settings/persistence.js';
import { buildHolonSite, type SiteSource } from './build.js';
import { sitesAt } from './meeting.js';
import { normalizeSiteSettings } from './settings.js';
import type { HolonSite } from './types.js';

/** How long the relays get to answer for one holon. */
export const SITE_READ_MS = 8000;

/** Partners one site reads: a page, not a crawl. Linked partners come before those met at a meeting place. */
export const SITE_PARTNER_LIMIT = 60;

const POLL_MS = 200;

export interface ReadHolonSiteOptions {
  /** Bound on the relay catch-up of each holon read (default {@link SITE_READ_MS}). */
  catchUpMs?: number;
  now?: Date;
  /** How many days ahead the programme looks. */
  days?: number;
}

async function standingOf(hs: HoloSphere, holon: string): Promise<string> {
  const { status } = await writeAcceptance(hs, holon);
  if (status === 'accepted') throw new Error(`readHolonSite needs a reader with no seat in ${holon}: a seated key can open sealed records, and this view is public`);
  return status;
}

/** The holon's records, once its relays have answered; throws when they do not in time. */
async function readRecords(hs: HoloSphere, holon: string, ms: number): Promise<unknown[]> {
  const until = Date.now() + ms;
  for (;;) {
    const rows = ((await hs.getAll(holon, OFFER_RECORD_LENS)) ?? []) as unknown[];
    if (caughtUp(hs, holon, OFFER_RECORD_LENS)) return rows;
    if (Date.now() >= until) throw new HolonFrontUnreachable(holon, ms);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/**
 * A partner, when it agreed to send its records here: by its half of a link,
 * or by standing at the same meeting place. Null when it did not, or nobody
 * speaks for it.
 */
async function readPartner(hs: HoloSphere, holon: string, partner: string, name: string | undefined, meeting: string | undefined, ms: number): Promise<SiteSource | null> {
  if ((await standingOf(hs, partner)) === 'open') return null;
  const settings = await readHolonSettings(hs, partner);
  if (!meeting || normalizeSiteSettings(settings).meeting !== meeting) {
    const theirs = await counterpartConfig(hs, partner, holon);
    if (!theirs?.outbound.includes(OFFER_RECORD_LENS)) return null;
  }
  const quests = await readRecords(hs, partner, ms);
  const said = cleanName(settings?.name) ?? '';
  const own = said && !isPlaceholderName(said, partner) ? said : '';
  return {
    identity: { holon: partner, name: own || name || shortId(partner) || partner, ...normalizeSiteSettings(settings) },
    quests,
    ...(typeof settings?.timezone === 'string' ? { timezone: settings.timezone } : {}),
  };
}

export async function readHolonSite(hs: HoloSphere, holon: string, opts: ReadHolonSiteOptions = {}): Promise<HolonSite> {
  const h = String(holon ?? '').trim();
  const ms = opts.catchUpMs ?? SITE_READ_MS;
  const front = await readHolonFront(hs, h, { catchUpMs: ms });
  const standing = await standingOf(hs, h);
  const settings = await readHolonSettings(hs, h);
  const when = { ...(opts.now ? { now: opts.now } : {}), ...(opts.days ? { days: opts.days } : {}) };
  // Nobody speaks for it: anyone could have written what is there.
  if (standing === 'open') return buildHolonSite({ front, settings: null, quests: [], ...when });

  const [quests, links] = await Promise.all([readRecords(hs, h, ms), getFederationSnapshot(hs, h)]);
  const linked = links.federated.filter((p) => links.lensConfig[p]?.inbound.includes(OFFER_RECORD_LENS));
  const { meeting } = normalizeSiteSettings(settings);
  const met = meeting ? (await sitesAt(hs, meeting, { catchUpMs: ms })).map((s) => s.holon) : [];
  const receiving = [...new Set([...linked, ...met])].filter((p) => p !== h).slice(0, SITE_PARTNER_LIMIT);
  const partners: SiteSource[] = [];
  const unread: string[] = [];
  const read = await Promise.allSettled(receiving.map((p) => readPartner(hs, h, p, links.partnerNames[p], meeting, ms)));
  read.forEach((r, i) => {
    if (r.status === 'rejected') unread.push(receiving[i]);
    else if (r.value) partners.push(r.value);
  });
  return buildHolonSite({ front, settings, quests, partners, unread, ...when });
}
