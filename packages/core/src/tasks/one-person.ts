// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * A card lists each person once.
 *
 * The same person can reach a card under several ids: added by their Telegram
 * id, then joining from a screen signed in with their own key. Each surface
 * writes the id it knows, so the rule is kept where every write passes:
 * `attachOnePerson` wraps `put` on a HoloSphere instance and, before a roster
 * is stored, folds the entries that are one person into one. `createHoloSphere`
 * attaches it to every instance, outside the ledger and the roster mirror, so
 * those account and mirror the card as it is saved.
 *
 * Who is one person is the identity directory's word (`../users/person.ts`),
 * from the providers the card's holon trusts. It is asked only when a card could be listing someone twice.
 */

import { splitWriteArgs } from '../holosphere/write-target.js';
import { personDirectory, type PersonDirectoryHost } from '../users/person.js';
import { ROSTER_LENSES } from './roster-mirror.js';
import type { Quest, QuestParticipant } from './types.js';

const HEX64 = /^[0-9a-f]{64}$/i;

/** The lists on a card that name people. */
const PEOPLE_FIELDS = ['participants', 'hosts', 'appreciation'] as const;

type People = Partial<Pick<Quest, 'participants' | 'hosts' | 'appreciation' | 'timeTracking'>>;

const idOf = (p: unknown): string => String((p as QuestParticipant | null)?.id ?? '');

/** How well an entry stands for the person: by their id, by that id as text, by a key. */
const rank = (p: QuestParticipant, person: string): number =>
  idOf(p) !== person ? 0 : typeof p.id === 'number' ? 2 : 1;

/**
 * The lists to change so that everyone is on the card once, or null when they
 * are. The entry under the person's own id stays, in the place they first had;
 * someone listed only by a key keeps the entry they made. Hours logged under a
 * dropped id go with the person.
 */
export function listPeopleOnce(quest: Quest, personOf: (id: string) => string): People | null {
  const out: People = {};
  const moved = new Map<string, string>();
  for (const field of PEOPLE_FIELDS) {
    const list = quest[field] as QuestParticipant[] | undefined;
    if (!Array.isArray(list)) continue;
    const kept: QuestParticipant[] = [];
    const placeOf = new Map<string, number>();
    for (const entry of list) {
      const id = idOf(entry);
      const person = id && personOf(id);
      const place = person ? placeOf.get(person) : undefined;
      if (place === undefined) {
        if (person) placeOf.set(person, kept.length);
        kept.push(entry);
        continue;
      }
      const stays = rank(entry, person) > rank(kept[place], person) ? entry : kept[place];
      const goes = stays === entry ? kept[place] : entry;
      kept[place] = stays;
      if (idOf(goes) !== idOf(stays)) moved.set(idOf(goes), idOf(stays));
    }
    if (kept.length !== list.length) (out as Record<string, unknown>)[field] = kept;
  }
  if (!Object.keys(out).length) return null;

  const hours = quest.timeTracking as Record<string, number> | undefined;
  if (hours && typeof hours === 'object' && [...moved.keys()].some((id) => id in hours)) {
    const next = { ...hours };
    for (const [from, to] of moved) {
      if (!(from in next)) continue;
      next[to] = (Number(next[to]) || 0) + (Number(next[from]) || 0);
      delete next[from];
    }
    out.timeTracking = next as Quest['timeTracking'];
  }
  return out;
}

/** Could a list hold one person twice? An id repeated, or a key beside anyone else. */
function mayRepeat(quest: Quest): boolean {
  return PEOPLE_FIELDS.some((field) => {
    const list = quest[field];
    if (!Array.isArray(list) || list.length < 2) return false;
    const ids = list.map(idOf).filter(Boolean);
    return new Set(ids).size < ids.length || ids.some((id) => HEX64.test(id));
  });
}

/** The slice of a HoloSphere instance the rule touches. */
export interface OnePersonHost extends PersonDirectoryHost {
  put(holon: string | null, lens: string, data: any, passwordOrOptions?: any, options?: any): Promise<any>;
  isHologram?(data: unknown): boolean;
}

const ATTACHED = Symbol.for('holons.onePerson.attached');

/** True when `attachOnePerson` already wrapped this instance. */
export function hasOnePerson(host: unknown): boolean {
  return !!host && typeof host === 'object' && (host as any)[ATTACHED] === true;
}

/**
 * Wrap `host.put` so a card is never stored with one person listed twice.
 * Like the rest of a write, the caller's record is updated to what was
 * stored. Idempotent; returns the same instance.
 */
export function attachOnePerson<T extends OnePersonHost>(host: T): T {
  if (hasOnePerson(host)) return host;
  const rawPut = host.put;

  host.put = async function onePersonPut(this: T, holon: any, lens: any, data: any, passwordOrOptions: any = null, options: any = {}) {
    const eligible =
      holon != null &&
      ROSTER_LENSES.includes(lens) &&
      data &&
      typeof data === 'object' &&
      data._deleted !== true &&
      !(host.isHologram?.(data) ?? false) &&
      // A federated copy is its source's card: folded there, not here.
      !splitWriteArgs(passwordOrOptions, options).options.preserveFederationMeta;
    if (eligible && mayRepeat(data)) {
      const people = await personDirectory(host).byKey(String(holon));
      const once = listPeopleOnce(data, (id) => people.get(id.toLowerCase()) ?? id);
      if (once) Object.assign(data, once);
    }
    return rawPut.call(this, holon, lens, data, passwordOrOptions, options);
  } as T['put'];

  Object.defineProperty(host, ATTACHED, { value: true, enumerable: false });
  return host;
}
