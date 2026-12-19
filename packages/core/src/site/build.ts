// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Records in, public view out. Pure.

import type { HolonFront } from '../dna/front.js';
import { demandQuantity, demandUnit } from '../inventory/scarcity.js';
import { isPublishedNeed } from '../needs/types.js';
import { holonOf } from '../offers/supply.js';
import { matchOffersToNeeds, toMarketNeeds, toMarketOffers, type MarketNeed, type MarketOffer } from '../offers/match.js';
import { parseInstant, toLocalDateField, toLocalTimeField } from '../datetime/index.js';
import { isEventQuest } from '../tasks/kind.js';
import { agendaEntries } from '../tasks/placement.js';
import { questFrequency } from '../tasks/recurrence.js';
import { isTimedValue, questSchedule } from '../tasks/schedule.js';
import type { Quest } from '../tasks/types.js';
import { normalizeSiteSettings } from './settings.js';
import { HOLON_SITE_SCHEMA, PROGRAMME_DAYS, type HolonSite, type SiteEvent, type SiteIdentity, type SiteNeed, type SiteOpportunity, type SitePartner, type SiteYield } from './types.js';

const MAX_TITLE = 200;
const MAX_TEXT = 2000;

/** A holon's records as read from its own `quests` lens. */
export interface SiteSource {
  identity: SiteIdentity;
  quests: readonly unknown[];
  timezone?: string;
}

export interface SiteItems {
  programme: SiteEvent[];
  needs: SiteNeed[];
  yields: SiteYield[];
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? [...v.trim()].slice(0, max).join('') : '');

/** A timezone the runtime knows, else undefined (the process's own is used). */
function zoneOf(tz: string | undefined): string | undefined {
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/** The holon's own live records: a partner's copy in its lens is the partner's to show. */
function ownRecords(source: SiteSource): Quest[] {
  return source.quests.filter((r): r is Quest => {
    const q = r as Quest | null;
    return !!q && typeof q === 'object' && q.id != null && q._deleted !== true && (q as { _locked?: unknown })._locked !== true && holonOf(q, source.identity.holon) === source.identity.holon;
  });
}

const fresh = (r: Quest, now: number): boolean => {
  const at = (r as { expires_at?: unknown }).expires_at;
  return typeof at !== 'number' || at > now;
};

function item(r: Quest, quantity: number, unit: string) {
  const description = text(r.description, MAX_TEXT);
  const category = text(r.category, MAX_TITLE);
  const at = (r as { expires_at?: unknown }).expires_at;
  return {
    id: String(r.id),
    title: text(r.title, MAX_TITLE) || String(r.id),
    ...(description ? { description } : {}),
    ...(category ? { category } : {}),
    quantity,
    unit,
    ...(typeof at === 'number' ? { expires: new Date(at).toISOString() } : {}),
  };
}

/** A holon's market records, its own and still good at `now`. */
function market(source: SiteSource, now: number): { offers: MarketOffer[]; needs: MarketNeed[] } {
  const own = ownRecords(source).filter((r) => fresh(r, now));
  return {
    offers: toMarketOffers(own.filter((r) => r.type === 'offer'), source.identity.holon, now),
    needs: toMarketNeeds(own.filter((r) => r.type === 'need'), source.identity.holon),
  };
}

const ZONED = /(?:Z|[+-]\d\d:?\d\d)$/;

/**
 * A repeat's start in the form its series was written in. Core spells a timed
 * repeat as a UTC instant, reckoned on this machine's clock: for a series
 * written as plain local time, "18:00" would come out as an instant of the
 * SERVER's 18:00 and be shown an hour off wherever the holon's zone differs.
 */
function repeatWhen(series: unknown, when: string): string {
  if (!isTimedValue(when) || ZONED.test(String(series).trim())) return when;
  const at = parseInstant(when);
  return at ? `${toLocalDateField(at)}T${toLocalTimeField(at)}` : when;
}

/** The programme with each series once, at its next date. */
export function upNext(programme: readonly SiteEvent[]): SiteEvent[] {
  const seen = new Set<string>();
  return programme.filter((e) => {
    if (!e.repeats) return true;
    const series = e.id.slice(0, e.id.lastIndexOf('@'));
    if (seen.has(series)) return false;
    seen.add(series);
    return true;
  });
}

/** The programme, needs and yields a holon shows the world. Tasks are internal and never shown. */
export function siteItems(source: SiteSource, now = new Date(), days = PROGRAMME_DAYS): SiteItems {
  const zone = zoneOf(source.timezone);
  const own = ownRecords(source);

  const programme: SiteEvent[] = [];
  for (const q of own) {
    if (!isEventQuest(q)) continue;
    const description = text(q.description, MAX_TEXT);
    const location = text(q.location, MAX_TITLE);
    for (const e of agendaEntries(q, now, days, zone)) {
      const schedule = questSchedule(e.occurrence ? e.occurrence.schedule : q);
      const when = e.occurrence ? repeatWhen(q.when, e.when) : e.when;
      const repeats = e.occurrence ? questFrequency(q) : null;
      programme.push({
        id: e.occurrence ? `${q.id}@${when}` : String(q.id),
        title: text(q.title, MAX_TITLE) || String(q.id),
        ...(description ? { description } : {}),
        ...(location ? { location } : {}),
        when,
        start: e.start.toISOString(),
        ...(schedule.end ? { ends: schedule.end.toISOString() } : {}),
        allDay: schedule.allDay,
        ...(repeats ? { repeats } : {}),
      });
    }
  }
  programme.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));

  // Every open need and offer shows; only those with a category can be matched.
  const needs: SiteNeed[] = [];
  const yields: SiteYield[] = [];
  for (const r of own) {
    if (!fresh(r, now.getTime())) continue;
    if (isPublishedNeed(r) && (r.status === 'requested' || r.status === 'offered')) {
      needs.push({ ...item(r, demandQuantity(r), demandUnit(r) ?? 'one'), ...(r.urgency === 'urgent' ? { urgent: true as const } : {}) });
    } else if (r.type === 'offer') {
      // A category is only needed to match: lend the record one to be read as supply.
      const [o] = toMarketOffers([{ ...r, category: text(r.category, MAX_TITLE) || '-' }], source.identity.holon, now.getTime());
      if (!o) continue;
      yields.push({
        ...item(r, o.quantity, o.unit),
        mode: o.mode,
        ...(typeof o.offer.price === 'number' ? { price: o.offer.price, ...(o.offer.currency ? { currency: String(o.offer.currency) } : {}) } : {}),
      });
    }
  }
  const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title);
  needs.sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent) || byTitle(a, b));
  yields.sort(byTitle);
  return { programme, needs, yields };
}

/**
 * Where this holon and its partners can help each other: core's market plan
 * over everyone's open needs and offers, so nothing is proposed twice and a
 * holon's own need is covered from its own shelf first. Category and unit
 * must both agree. Only pairs between us and a partner come back; what two
 * partners could do together is theirs to see.
 */
export function findOpportunities(me: SiteSource, partners: readonly SiteSource[], now = new Date()): SiteOpportunity[] {
  const all = [me, ...partners].map((s) => market(s, now.getTime()));
  // The plan pairs by category alone; "20 kg" never answers "3 hours".
  const keyed = <T extends { category: string; unit?: string }>(m: T): T => ({ ...m, category: JSON.stringify([m.category.toLowerCase(), (m.unit ?? 'one').toLowerCase()]) });
  const offers = all.flatMap((m) => m.offers).map(keyed);
  const needs = all.flatMap((m) => m.needs).map(keyed);
  const mine = me.identity.holon;
  const plan = matchOffersToNeeds(offers, needs, (from, to) => (from === to ? 0 : from === mine || to === mine ? 1 : Infinity), { now: now.getTime() });

  const offerBy = new Map(offers.map((o) => [o.offerId, o]));
  const needBy = new Map(needs.map((n) => [n.needId, n]));
  const who = new Map(partners.map((p) => [p.identity.holon, p.identity]));
  const out: SiteOpportunity[] = [];
  for (const leg of plan.legs) {
    if (leg.offerHolonId === leg.needHolonId) continue;
    const direction = leg.offerHolonId === mine ? 'give' : 'receive';
    const partner = who.get(direction === 'give' ? leg.needHolonId : leg.offerHolonId);
    const offer = offerBy.get(leg.offerId);
    const need = needBy.get(leg.needId);
    if (!partner || !offer || !need) continue;
    out.push({
      id: `${leg.offerId}~${leg.needId}`,
      direction,
      partner,
      need: { id: leg.needId, title: text(need.need.title, MAX_TITLE) },
      yield: { id: leg.offerId, title: text(offer.offer.title, MAX_TITLE) },
      category: text(need.need.category, MAX_TITLE),
      quantity: leg.quantity,
      unit: offer.unit,
    });
  }
  return out.sort((a, b) => a.partner.name.localeCompare(b.partner.name) || a.need.title.localeCompare(b.need.title));
}

export interface HolonSiteInput {
  front: HolonFront;
  settings?: Record<string, unknown> | null;
  quests: readonly unknown[];
  partners?: readonly SiteSource[];
  unread?: readonly string[];
  now?: Date;
  /** How many days ahead the programme looks (default {@link PROGRAMME_DAYS}). */
  days?: number;
}

/** The public website view of a holon, from what was read. */
export function buildHolonSite(input: HolonSiteInput): HolonSite {
  const { front, settings } = input;
  const now = input.now ?? new Date();
  const days = input.days ?? PROGRAMME_DAYS;
  const timezone = zoneOf(typeof settings?.timezone === 'string' ? settings.timezone : undefined);
  const identity: SiteIdentity = { holon: front.holon, name: front.name, ...normalizeSiteSettings(settings) };
  const me: SiteSource = { identity, quests: input.quests, ...(timezone ? { timezone } : {}) };
  const partners = input.partners ?? [];
  return {
    schema: HOLON_SITE_SCHEMA,
    ...identity,
    about: front.about,
    ...(front.picture ? { picture: front.picture } : {}),
    ...(front.color ? { color: front.color } : {}),
    ...(timezone ? { timezone } : {}),
    genes: front.genes.map((g) => ({
      id: g.id,
      kind: g.kind,
      title: g.title,
      blurb: g.blurb,
      cards: g.alleles.map((a) => ({ title: a.title, body: a.body ?? '' })),
    })),
    ...siteItems(me, now, days),
    partners: partners.map((p): SitePartner => ({ ...p.identity, ...siteItems(p, now, days) })),
    opportunities: findOpportunities(me, partners, now),
    unread: [...(input.unread ?? [])],
    read: now.toISOString(),
  };
}
