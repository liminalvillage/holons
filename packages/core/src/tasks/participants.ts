// Pure helpers for task `participants` and `appreciation` arrays.
// Returned tasks are new objects; inputs are not mutated.
//
// Someone can be on a card under any id they go by: their Telegram id, or a
// key they signed in with. Where a helper takes `ids`, pass them all and the
// person is found whichever one lists them; one id alone is looked for as it
// is. `take-part.ts` looks the ids up and is what a surface calls.

import { isOneOf, type PersonIds } from '../users/person.js';
import type { Quest, QuestParticipant } from './types.js';

function sameId(a: QuestParticipant | undefined, ids: PersonIds): boolean {
  return isOneOf(a?.id, ids);
}

/**
 * A quest's people list as an array, tolerating wire-format records where the
 * field is missing (no one has joined yet) or arrives as a JSON string (older
 * bot writes / wire round-trips). Never throws — a quest fresh off the graph
 * must be joinable.
 */
function listOf(value: unknown): QuestParticipant[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* not JSON — treat as empty */
    }
  }
  return [];
}

export function addParticipant(task: Quest, user: QuestParticipant, ids: PersonIds = user.id ?? []): Quest {
  const participants = listOf(task.participants);
  if (participants.some((p) => sameId(p, ids))) {
    return { ...task, participants };
  }
  return { ...task, participants: [...participants, user] };
}

export function removeParticipant(task: Quest, userId: PersonIds): Quest {
  return {
    ...task,
    participants: listOf(task.participants).filter((p) => !sameId(p, userId)),
  };
}

/**
 * Toggle participation. Participation and appreciation are mutually exclusive
 * per member — someone is either a *doer* (participant) or a *thanker*
 * (appreciator) of a quest, never both — so joining always clears that member's
 * appreciation.
 */
export function toggleParticipant(task: Quest, user: QuestParticipant, ids: PersonIds = user.id ?? []): Quest {
  if (user.id == null) return addParticipant(task, user);
  const next = hasParticipant(task, ids)
    ? removeParticipant(task, ids)
    : addParticipant(task, user, ids);
  return removeAppreciation(next, ids);
}

export function addAppreciation(task: Quest, user: QuestParticipant, ids: PersonIds = user.id ?? []): Quest {
  const current = listOf(task.appreciation);
  if (current.some((p: QuestParticipant) => sameId(p, ids))) {
    return { ...task, appreciation: current };
  }
  return { ...task, appreciation: [...current, user] };
}

export function removeAppreciation(task: Quest, userId: PersonIds): Quest {
  return {
    ...task,
    appreciation: listOf(task.appreciation).filter(
      (p: QuestParticipant) => !sameId(p, userId)
    ),
  };
}

/**
 * Toggle appreciation. Mutually exclusive with participation (see
 * {@link toggleParticipant}) — appreciating always removes the member from the
 * participants first.
 */
export function toggleAppreciation(task: Quest, user: QuestParticipant, ids: PersonIds = user.id ?? []): Quest {
  if (user.id == null) return addAppreciation(task, user);
  const cleared = removeParticipant(task, ids);
  return hasAppreciation(cleared, ids)
    ? removeAppreciation(cleared, ids)
    : addAppreciation(cleared, user, ids);
}

/**
 * Replace the roster wholesale — the shape an edit form saves: whoever is on
 * the new list is a participant, whoever isn't is gone. Duplicate ids fold to
 * the first spelling, and the participate-XOR-appreciate rule still holds:
 * every member put on the roster leaves the appreciation list.
 */
export function setParticipants(task: Quest, participants: QuestParticipant[]): Quest {
  const seen = new Set<string>();
  const roster: QuestParticipant[] = [];
  for (const p of participants) {
    if (p?.id == null) continue;
    const key = String(p.id);
    if (seen.has(key)) continue;
    seen.add(key);
    roster.push(p);
  }
  const appreciation = listOf(task.appreciation).filter(
    (p) => p?.id == null || !seen.has(String(p.id))
  );
  return { ...task, participants: roster, appreciation };
}

/** A quest's participants as an array, however the field arrived off the wire. */
export function participantsOf(task: Pick<Quest, 'participants'> | null | undefined): QuestParticipant[] {
  return listOf(task?.participants);
}

/** Does this person take part? By id, however it was written (`7` or `"7"`). */
export function hasParticipant(task: Pick<Quest, 'participants'> | null | undefined, userId: PersonIds): boolean {
  return participantsOf(task).some((p) => sameId(p, userId));
}

/** Is this person among those who appreciate the quest? */
export function hasAppreciation(task: Pick<Quest, 'appreciation'> | null | undefined, userId: PersonIds): boolean {
  return listOf(task?.appreciation).some((p) => sameId(p, userId));
}

/**
 * Who joined and who left between two rosters, by id. Core mirrors each
 * change into the person's own holon on the write itself (see
 * `roster-mirror.ts`); a UI asks only to tell someone they were added.
 */
export function rosterDiff(
  before: QuestParticipant[] | undefined,
  after: QuestParticipant[] | undefined
): { joined: QuestParticipant[]; left: QuestParticipant[] } {
  const was = new Set(listOf(before).map((p) => String(p?.id)));
  const now = new Set(listOf(after).map((p) => String(p?.id)));
  return {
    joined: listOf(after).filter((p) => p?.id != null && !was.has(String(p.id))),
    left: listOf(before).filter((p) => p?.id != null && !now.has(String(p.id))),
  };
}
