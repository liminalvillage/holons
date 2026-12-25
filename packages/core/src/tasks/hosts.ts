// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who leads an event. When an event names hosts, THEY are the ones credited
// for it — the completion and the thanks (`appreciation`) go to them. With no
// host named, everyone who took part is credited, as on any task.
// `completion-plan.ts` asks `creditedMembers`; nothing else decides.
//
// Core owns the rule; UIs edit the list with the helpers below and never
// decide for themselves who gets the credit.

import { isOneOf, type PersonIds } from '../users/person.js';
import { isEventQuest } from './kind.js';
import type { Quest, QuestParticipant } from './types.js';

/** The stored list, tolerating a missing field or a JSON string off the wire. */
function stored(value: unknown): QuestParticipant[] {
  let list: unknown = value;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: QuestParticipant[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const host = raw as QuestParticipant;
    if (host.id == null || String(host.id) === '') continue;
    if (out.some((h) => isOneOf(h.id, host.id!))) continue;
    out.push(host);
  }
  return out;
}

/**
 * The hosts named on an event. Empty when nobody is named, and for anything
 * that is not an event — tasks and marketplace items have no hosts.
 */
export function hostsOf(quest: Quest | null | undefined): QuestParticipant[] {
  if (!quest || !isEventQuest(quest)) return [];
  return stored(quest.hosts);
}

/** Does this person host the event? By one id, or by every id they go by. */
export function isHost(quest: Quest | null | undefined, userId: PersonIds): boolean {
  return hostsOf(quest).some((h) => isOneOf(h.id, userId));
}

export function addHost(quest: Quest, user: QuestParticipant, ids: PersonIds = user.id ?? []): Quest {
  const hosts = stored(quest.hosts);
  if (user.id == null || hosts.some((h) => isOneOf(h.id, ids))) return { ...quest, hosts };
  return { ...quest, hosts: [...hosts, user] };
}

export function removeHost(quest: Quest, userId: PersonIds): Quest {
  return { ...quest, hosts: stored(quest.hosts).filter((h) => !isOneOf(h.id, userId)) };
}

export function toggleHost(quest: Quest, user: QuestParticipant, ids: PersonIds = user.id ?? []): Quest {
  if (user.id == null) return quest;
  return stored(quest.hosts).some((h) => isOneOf(h.id, ids)) ? removeHost(quest, ids) : addHost(quest, user, ids);
}

/**
 * Who a quest credits — its completion and its appreciation: the hosts when
 * an event names any, otherwise everyone who took part.
 */
export function creditedMembers(quest: Quest): QuestParticipant[] {
  const hosts = hostsOf(quest);
  if (hosts.length) return hosts;
  return Array.isArray(quest.participants) ? quest.participants : [];
}
