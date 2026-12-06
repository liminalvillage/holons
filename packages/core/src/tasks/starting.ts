// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

// WHAT IS STARTING NOW — the tasks and events a chat announces as they
// begin ("X is starting now"). One rule for every bot:
//
//   - an open task or event (not completed, cancelled, deleted), of any
//     holon's `quests` lens;
//   - with a TIMED start (`when` carries a time of day): an all-day item has
//     no moment to announce;
//   - whose start fell inside the window (since, now];
//   - a recurring series contributes each occurrence that started in the
//     window and is not ticked off (`completedOccurrences`), expanded
//     read-side by recurrence.ts — no per-occurrence records, no cron.
//
// Pure: which of these were already announced is the caller's memory
// (`@holons/core/scheduler` chat notices, keyed by quest id + `when`).

import { questKind } from './kind.js';
import { isQuestSettled } from './dependencies.js';
import { isRecurring, questOccurrences } from './recurrence.js';
import { isTimedValue, questSchedule } from './schedule.js';
import type { Quest } from './types.js';

/** One start to announce. */
export interface StartingQuest {
  quest: Quest;
  /** The quest's id. */
  id: string;
  /** The occurrence's start as the quest spells it (its own `when` for a one-off). */
  when: string;
  start: Date;
  kind: 'task' | 'event';
}

/** Open timed tasks/events (and series occurrences) that started in (since, now]. */
export function startingQuests(
  quests: Iterable<Quest | null | undefined>,
  since: Date,
  now: Date,
): StartingQuest[] {
  const lo = since.getTime();
  const hi = now.getTime();
  const out: StartingQuest[] = [];
  if (!(hi > lo)) return out;
  for (const q of quests) {
    if (!q || q.id == null || String(q.id) === '') continue;
    if (isQuestSettled(q)) continue;
    const kind = questKind(q);
    if (kind !== 'task' && kind !== 'event') continue;
    if (!isTimedValue(q.when)) continue;
    const id = String(q.id);
    if (isRecurring(q)) {
      for (const occ of questOccurrences(q, { start: since, end: now })) {
        const t = occ.start.getTime();
        if (t > lo && t <= hi && !occ.completed)
          out.push({ quest: q, id, when: occ.when, start: occ.start, kind });
      }
      continue;
    }
    const start = questSchedule(q).start;
    if (start && start.getTime() > lo && start.getTime() <= hi)
      out.push({ quest: q, id, when: String(q.when), start, kind });
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}
