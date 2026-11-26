// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

// Domain events about task work. This is only the event SHAPE plus pure
// detectors — delivery (email, push, Telegram DM) belongs to a notifications
// consumer, which subscribes through `TaskEventSink`.

import type { Quest } from './types.js';
import { dueAt, isDueSoon, taskAssignees } from './work.js';

export type TaskEvent =
  | {
      type: 'task.assigned';
      holonId: string;
      taskId: string;
      title: string;
      /** The newly assigned member. */
      userId: string;
      /** Who made the change, when known. */
      by?: string;
      at: number;
    }
  | {
      type: 'task.dueSoon';
      holonId: string;
      taskId: string;
      title: string;
      /** Everyone to notify: assignees (falls back to participants). */
      userIds: string[];
      /** Due instant, ms since epoch. */
      dueAt: number;
      at: number;
    };

/** Anything a notifications layer registers to receive task events. */
export type TaskEventSink = (event: TaskEvent) => void | Promise<void>;

const idOf = (t: Quest) => String(t.id ?? '');

/**
 * `task.assigned` for every member in `after`'s assignees that was not in
 * `before` (pass null for a brand-new task). Self-assignment (by === userId)
 * is skipped — nobody needs telling they assigned themselves.
 */
export function assignmentEvents(
  holonId: string,
  before: Quest | null,
  after: Quest,
  opts: { by?: string | number; now?: number } = {},
): TaskEvent[] {
  const was = new Set(before ? taskAssignees(before) : []);
  const by = opts.by == null ? undefined : String(opts.by);
  const at = opts.now ?? Date.now();
  return taskAssignees(after)
    .filter((u) => !was.has(u) && u !== by)
    .map((userId) => ({
      type: 'task.assigned' as const,
      holonId,
      taskId: idOf(after),
      title: String(after.title ?? ''),
      userId,
      ...(by ? { by } : {}),
      at,
    }));
}

/**
 * `task.dueSoon` for open tasks falling due within `withinMs` (default 24 h).
 * Callers keep their own "already notified" ledger keyed on taskId + dueAt;
 * the detector is stateless.
 */
export function dueSoonEvents(
  holonId: string,
  tasks: readonly Quest[],
  opts: { now?: number; withinMs?: number } = {},
): TaskEvent[] {
  const now = opts.now ?? Date.now();
  const out: TaskEvent[] = [];
  for (const t of tasks) {
    if (!isDueSoon(t, now, opts.withinMs)) continue;
    const assignees = taskAssignees(t);
    const userIds = assignees.length
      ? assignees
      : (Array.isArray(t.participants) ? t.participants : [])
          .filter((p) => p?.id != null)
          .map((p) => String(p.id));
    if (!userIds.length) continue;
    out.push({
      type: 'task.dueSoon',
      holonId,
      taskId: idOf(t),
      title: String(t.title ?? ''),
      userIds,
      dueAt: dueAt(t)!.getTime(),
      at: now,
    });
  }
  return out;
}

/** Fire events at a sink, never letting one failure stop the rest. */
export async function emitTaskEvents(
  sink: TaskEventSink | undefined,
  events: readonly TaskEvent[],
): Promise<void> {
  if (!sink) return;
  for (const e of events) {
    try {
      await sink(e);
    } catch {
      /* a consumer must not break task writes */
    }
  }
}
