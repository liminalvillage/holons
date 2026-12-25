// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Someone presses Join, Leave or Appreciate on a card.
 *
 * The one way in and out for every surface. A card can list a person under any
 * id they go by (their Telegram id, a key they linked), so each of these asks
 * the identity directory of the card's holon first and then applies the rule
 * in `participants.ts`. A surface hands over the card and the person, saves
 * what comes back, and never compares ids itself.
 *
 * `holon` is where the card lives: the owner's, for a card shown through a
 * hologram. Nothing here writes.
 *
 * A screen that has to answer within the tap keeps the directory at hand
 * (`personDirectory(hs).watch`) and calls the pure helpers with it.
 */

import { personDirectory, type PersonDirectoryHost, type PersonIds } from '../users/person.js';
import { mayComplete } from './completion.js';
import {
  hasAppreciation,
  hasParticipant,
  removeAppreciation,
  removeParticipant,
  toggleAppreciation,
  toggleParticipant,
} from './participants.js';
import { logTime, type LogTimeResult } from './time-tracking.js';
import type { Quest, QuestParticipant } from './types.js';

/** What became of the card, and where the person stands on it. */
export interface CardChange {
  /** The card to save; the one handed in is left as it was. */
  quest: Quest;
  /** Are they on the list now: taking part, or appreciating? */
  on: boolean;
  /** False when the card already said so, so there is nothing to save. */
  changed: boolean;
}

type Id = string | number;

const idsOn = async (host: PersonDirectoryHost, holon: Id, id: Id | null | undefined): Promise<PersonIds> =>
  id == null || String(id) === '' ? [] : personDirectory(host).idsOf(String(holon), id);

/** One of the card's two lists, and `participants.ts`'s rule for it. */
interface ListRule {
  has(quest: Quest, ids: PersonIds): boolean;
  toggle(quest: Quest, user: QuestParticipant, ids: PersonIds): Quest;
  remove(quest: Quest, ids: PersonIds): Quest;
}

const TAKING_PART: ListRule = { has: hasParticipant, toggle: toggleParticipant, remove: removeParticipant };
const APPRECIATING: ListRule = { has: hasAppreciation, toggle: toggleAppreciation, remove: removeAppreciation };

/** Put them on the list, take them off it, or (`want` left out) turn it over. */
async function change(
  host: PersonDirectoryHost,
  holon: Id,
  quest: Quest,
  user: QuestParticipant,
  rule: ListRule,
  want?: boolean,
): Promise<CardChange> {
  const ids = await idsOn(host, holon, user.id);
  const on = rule.has(quest, ids);
  // Nobody to look for: a card is never joined by an entry without an id.
  if (want === on || user.id == null) return { quest, on, changed: false };
  const next = want === false ? rule.remove(quest, ids) : rule.toggle(quest, user, ids);
  return { quest: next, on: !on, changed: true };
}

/** Join the card. A doer is not also a thanker: their appreciation goes. */
export const joinCard = (host: PersonDirectoryHost, holon: Id, quest: Quest, user: QuestParticipant): Promise<CardChange> =>
  change(host, holon, quest, user, TAKING_PART, true);

/** Leave the card, whichever of their ids it lists. */
export const leaveCard = (host: PersonDirectoryHost, holon: Id, quest: Quest, user: QuestParticipant): Promise<CardChange> =>
  change(host, holon, quest, user, TAKING_PART, false);

/** The Join button: in when they are out, out when they are in. */
export const toggleJoin = (host: PersonDirectoryHost, holon: Id, quest: Quest, user: QuestParticipant): Promise<CardChange> =>
  change(host, holon, quest, user, TAKING_PART);

/** Appreciate the card. A thanker is not also a doer: they leave the participants. */
export const appreciateCard = (host: PersonDirectoryHost, holon: Id, quest: Quest, user: QuestParticipant): Promise<CardChange> =>
  change(host, holon, quest, user, APPRECIATING, true);

/** Take their appreciation back. */
export const unappreciateCard = (host: PersonDirectoryHost, holon: Id, quest: Quest, user: QuestParticipant): Promise<CardChange> =>
  change(host, holon, quest, user, APPRECIATING, false);

/** The Appreciate button. */
export const toggleAppreciate = (host: PersonDirectoryHost, holon: Id, quest: Quest, user: QuestParticipant): Promise<CardChange> =>
  change(host, holon, quest, user, APPRECIATING);

/** Does this person take part in the card, under any of their ids? */
export async function takesPart(host: PersonDirectoryHost, holon: Id, quest: Quest, id: Id): Promise<boolean> {
  return hasParticipant(quest, await idsOn(host, holon, id));
}

/** May this person complete the card, under any of their ids? See `mayComplete`. */
export async function mayCompleteCard(host: PersonDirectoryHost, holon: Id, quest: Quest, id: Id): Promise<boolean> {
  return mayComplete(quest, await idsOn(host, holon, id));
}

/** Log hours on the card (negative takes them back); see `logTime`. */
export async function logTimeOnCard(
  host: PersonDirectoryHost,
  holon: Id,
  quest: Quest,
  user: QuestParticipant,
  hours: number,
): Promise<LogTimeResult> {
  return logTime(quest, user, hours, await idsOn(host, holon, user.id));
}
