// Pure task-completion transform shared by all UIs and the MCP server.
//
// What this owns:
//   - Permission check (initiator OR host OR participant OR caller-supplied isAmbassador).
//   - Status guard (cannot complete a 'stopped' quest).
//   - Stamping `status: 'completed'` + `completed_at` + clearing `activeHolograms`.
//
// What this DOES NOT own (UI/persistence layers do their own):
//   - REA action events for initiator/participants/appreciation — handled by
//     the companion `completion-plan.ts` + `completion-execute.ts` helpers.
//   - Time-tracking -> expense docs (same — see completion-plan).
//   - Telegram message editing, reminder cancellation, federation propagation.

import type { Quest } from './types.js';
import { isOneOf, type PersonIds } from '../users/person.js';
import { isHost } from './hosts.js';
import { hasParticipant } from './participants.js';
import {
  isOccurrenceCompleted,
  isRecurring,
  markOccurrenceCompleted,
} from './recurrence.js';

export interface CompleteTaskOptions {
  /** ISO timestamp for `completed_at`. Defaults to new Date().toISOString(). */
  now?: string;
  /** Set true to bypass initiator/participant check (e.g. when caller has
   *  resolved holon-ambassador rights elsewhere). */
  isAmbassador?: boolean;
}

export type CompleteTaskResult =
  | { ok: true; task: Quest; releasedHolograms: unknown[] }
  | { ok: false; reason: 'already-completed' | 'stopped' | 'forbidden' };

/**
 * May this person complete the card: they started it, host it or take part.
 * By one id, or by every id they go by (`mayCompleteCard` looks them up). An
 * ambassador of the holon may too; that is the caller's to ask.
 */
export function mayComplete(task: Quest, completer: PersonIds): boolean {
  return isOneOf(task.initiator?.id, completer) || isHost(task, completer) || hasParticipant(task, completer);
}

export function applyTaskCompletion(
  task: Quest,
  completerId: string | number,
  options: CompleteTaskOptions = {},
): CompleteTaskResult {
  if (task.status === 'completed') return { ok: false, reason: 'already-completed' };
  if (task.status === 'stopped') return { ok: false, reason: 'stopped' };

  if (options.isAmbassador !== true && !mayComplete(task, completerId)) return { ok: false, reason: 'forbidden' };

  const releasedHolograms = (task as any).activeHolograms ?? [];
  const updated: Quest = {
    ...task,
    status: 'completed',
    completed_at: options.now ?? new Date().toISOString(),
    activeHolograms: [],
  } as Quest;

  return { ok: true, task: updated, releasedHolograms };
}

export type CompleteOccurrenceResult =
  | { ok: true; task: Quest; occurrence: string }
  | {
      ok: false;
      reason: 'already-completed' | 'stopped' | 'forbidden' | 'not-recurring';
    };

/**
 * Complete ONE occurrence of a recurring quest — the same guards as
 * {@link applyTaskCompletion}, but the series stays open: only
 * `completedOccurrences` gains `occurrence` (its stored start, see
 * `questOccurrences`). Credits are planned by `planOccurrenceCompletion`.
 */
export function applyOccurrenceCompletion(
  task: Quest,
  occurrence: string,
  completerId: string | number,
  options: CompleteTaskOptions = {},
): CompleteOccurrenceResult {
  if (!isRecurring(task)) return { ok: false, reason: 'not-recurring' };
  if (task.status === 'stopped') return { ok: false, reason: 'stopped' };
  if (isOccurrenceCompleted(task, occurrence)) {
    return { ok: false, reason: 'already-completed' };
  }
  if (options.isAmbassador !== true && !mayComplete(task, completerId)) return { ok: false, reason: 'forbidden' };

  const updated: Quest = {
    ...task,
    completedOccurrences: markOccurrenceCompleted(task, occurrence),
  };
  return { ok: true, task: updated, occurrence };
}
