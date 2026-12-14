// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

// WHERE a quest shows, given what it is (`kind`) and when it is (`schedule`,
// `recurrence`). Two surfaces, two different questions:
//
//   the calendar   is also a record of what happened. A past event stays on
//                  it, and so does a completed one — drawn as done. Only what
//                  never took place (cancelled) or is gone (deleted) leaves.
//
//   the task wall  is what is still ahead. A settled quest leaves it; a past
//                  event is never on it; an upcoming event may be, and a
//                  recurring series contributes ONE card — its next open
//                  occurrence — never a card per date. A task that slipped
//                  past its due date stays: the work is still to do.
//
// Core owns the rule; every UI filters on it and none re-derives it.

import { isQuestSettled } from './dependencies.js';
import { isAgendaQuest, questKind } from './kind.js';
import {
  isRecurring,
  nextOpenOccurrence,
  questOccurrences,
  type QuestOccurrence,
} from './recurrence.js';
import { dayNumberIn, questSchedule, scheduleDays } from './schedule.js';
import type { Quest } from './types.js';

/** Done — as opposed to cancelled or deleted, which also settle a quest. */
export function isQuestCompleted(quest: Quest): boolean {
  if (quest._deleted === true) return false;
  return (
    String(quest.status ?? '').toLowerCase() === 'completed' ||
    quest.completed === true
  );
}

/**
 * Does this quest belong on a calendar? A dated task or event, past or
 * future, open or completed. Draw a completed one as done
 * ({@link isQuestCompleted}).
 */
export function showsOnCalendar(quest: Quest): boolean {
  if (!isAgendaQuest(quest)) return false;
  if (quest._deleted === true) return false;
  if (String(quest.status ?? '').toLowerCase() === 'cancelled') return false;
  return questSchedule(quest).start !== null;
}

/** How a quest sits on the task wall. */
export interface TaskWallPlacement {
  /** The date its card shows: the next open occurrence's for a series. */
  due: Date | null;
  /** The occurrence the card stands for, when the quest recurs. */
  occurrence: QuestOccurrence | null;
}

/**
 * The quest's place on the task wall at `now`, or null when it has none.
 * Days are compared in the viewer's timezone (`timeZone`, else the
 * process's own), so an event earlier today is still "today" and stays until
 * the day is over.
 */
export function taskWallPlacement(
  quest: Quest,
  now: Date,
  timeZone?: string,
): TaskWallPlacement | null {
  if (isQuestSettled(quest)) return null;
  const kind = questKind(quest);
  if (kind !== 'task' && kind !== 'event') return null;
  const schedule = questSchedule(quest);

  if (isRecurring(quest)) {
    const occurrence = nextOpenOccurrence(quest, now);
    if (occurrence) return { due: occurrence.start, occurrence };
    // A series with nothing open ahead: an event has run its course, a task
    // keeps its card under the day the series began.
    return kind === 'task' ? { due: schedule.start, occurrence: null } : null;
  }

  if (kind === 'task') return { due: schedule.start, occurrence: null };
  const span = scheduleDays(schedule, timeZone);
  if (!span) return null;
  return span.last >= dayNumberIn(now, timeZone)
    ? { due: schedule.start, occurrence: null }
    : null;
}

/** One dated appearance of a quest on the agenda. */
export interface AgendaEntry {
  /** Its start in stored form: the quest's `when`, or the occurrence's. */
  when: string;
  start: Date;
  /** The occurrence it stands for, when the quest recurs. */
  occurrence: QuestOccurrence | null;
}

const DAY_MS = 86_400_000;
/** Repeats of one series the agenda looks through (a daily task, a year back). */
const MAX_AGENDA_REPEATS = 400;

/**
 * Where a quest sits on the look-ahead agenda — the calendar from TODAY
 * (in `timeZone`, else the process's zone) through `days` days on: what a
 * chat board or a "what's coming up" answer lists. Open quests only (a
 * settled one is history, not agenda); an event that started earlier today
 * is still on it until the day is over, like on the task wall. A recurring
 * series contributes each open repeat inside the window.
 */
export function agendaEntries(
  quest: Quest,
  now: Date,
  days: number,
  timeZone?: string,
): AgendaEntry[] {
  if (!showsOnCalendar(quest) || isQuestSettled(quest)) return [];
  const today = dayNumberIn(now, timeZone);
  const inWindow = (span: { first: number; last: number } | null) =>
    !!span && span.last >= today && span.first <= today + days;

  if (isRecurring(quest)) {
    const window = {
      start: new Date(now.getTime() - 2 * DAY_MS),
      end: new Date(now.getTime() + (days + 2) * DAY_MS),
    };
    return questOccurrences(quest, window, MAX_AGENDA_REPEATS)
      .filter((o) => !o.completed && inWindow(scheduleDays(questSchedule(o.schedule), timeZone)))
      .map((o) => ({ when: o.when, start: o.start, occurrence: o }));
  }
  const schedule = questSchedule(quest);
  if (!schedule.start || !inWindow(scheduleDays(schedule, timeZone))) return [];
  return [{ when: String(quest.when), start: schedule.start, occurrence: null }];
}

/**
 * How many tasks and events are still open at `now` — what the task wall
 * would show, counted. A recurring series counts once (its next open
 * occurrence), a settled or past quest not at all. The badge on a holon's
 * face and on its link reads this, so the number always matches the wall.
 */
export function countOpenQuests(quests: Iterable<Quest>, now: Date): number {
  let n = 0;
  for (const q of quests) if (q && taskWallPlacement(q, now)) n++;
  return n;
}
