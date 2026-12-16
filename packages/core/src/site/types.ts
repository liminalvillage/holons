// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a public website shows of a holon. A whitelist: every field here was
// chosen, nothing of a record is copied through, and nobody is named (who
// asked, who answered, handoff codes and reservations stay in the holon).

import type { QuestFrequency } from '../tasks/recurrence.js';

/** The wire version of the view: bumped on any change a reader must know about. */
export const HOLON_SITE_SCHEMA = 1;

/** How far ahead the programme looks: a season. */
export const PROGRAMME_DAYS = 120;

/** A holon as another site names it. */
export interface SiteIdentity {
  holon: string;
  name: string;
  /** Its public website (http/https). */
  url?: string;
  /** The key (hex) its agent listens on, for `@holons/core/negotiation`. */
  agent?: string;
  /** The meeting place it shows itself at, for `sitesAt`. */
  meeting?: string;
  /** Its group chat, where people can talk with it (https; see `chatLink`). */
  chat?: string;
}

/** One part of the holon's DNA: its purpose, values, practices, … */
export interface SiteGene {
  id: string;
  kind: string;
  title: string;
  blurb: string;
  cards: Array<{ title: string; body: string }>;
}

export interface SiteEvent {
  /** The event's id; a repeat of a series adds its date (`<id>@<when>`). */
  id: string;
  title: string;
  description?: string;
  location?: string;
  /** As stored: a date, or a date and time (a repeat's in the form of its series). */
  when: string;
  /** Start as an ISO instant, for sorting and drawing. */
  start: string;
  ends?: string;
  allDay: boolean;
  /** A repeat of a series, and how often it comes: each repeat is an event of its own here (`upNext` keeps one). */
  repeats?: QuestFrequency;
}

interface SiteItem {
  id: string;
  title: string;
  description?: string;
  category?: string;
  quantity: number;
  unit: string;
  /** ISO instant it is good until. */
  expires?: string;
}

export interface SiteNeed extends SiteItem {
  urgent?: true;
}

export interface SiteYield extends SiteItem {
  mode: 'give' | 'lend' | 'sell';
  price?: number;
  currency?: string;
}

export interface SitePartner extends SiteIdentity {
  programme: SiteEvent[];
  needs: SiteNeed[];
  yields: SiteYield[];
}

/** Where a partner's need meets this holon's yield, or the other way round. */
export interface SiteOpportunity {
  id: string;
  /** `give`: we have what they need. `receive`: they have what we need. */
  direction: 'give' | 'receive';
  partner: SiteIdentity;
  need: { id: string; title: string };
  yield: { id: string; title: string };
  category: string;
  quantity: number;
  unit: string;
}

export interface HolonSite extends SiteIdentity {
  schema: typeof HOLON_SITE_SCHEMA;
  about: string;
  picture?: string;
  /** `#rrggbb`. */
  color?: string;
  timezone?: string;
  genes: SiteGene[];
  programme: SiteEvent[];
  needs: SiteNeed[];
  yields: SiteYield[];
  partners: SitePartner[];
  opportunities: SiteOpportunity[];
  /** Linked partners that could not be read this time. */
  unread: string[];
  /** When this was read (ISO). */
  read: string;
}
