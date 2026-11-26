// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

// Work-management fields on a task: assignees, priority, due date, project and
// a workflow status. Pure helpers, no I/O — every UI calls these so a "late"
// or "mine" task means the same thing everywhere.
//
// Stored shape (all optional; absent => behaves exactly as before):
//
//   assignees       string[]  member ids responsible for the task. Distinct
//                             from `participants` (the doers who joined, which
//                             drive scoring): an assignee is *asked*, not
//                             *credited*.
//   priority        'none'|'low'|'medium'|'high'|'urgent'
//   dueDate         same two spellings as `when` (see ./schedule.ts): a bare
//                   `YYYY-MM-DD` is due at the END of that local day; an ISO
//                   instant is due at that moment.
//   projectId       free string grouping tasks.
//   workflowStatus  key into the holon's status list (see TaskStatusDef). The
//                   lifecycle `status` ('ongoing'/'completed'/...) keeps its
//                   existing meaning; completion always wins over this field.

import { parseInstant } from '../datetime/index.js';
import { isTimedValue } from './schedule.js';
import type { Quest } from './types.js';

// ---------------------------------------------------------------------------
// Priority

export const TASK_PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

const PRIORITY_RANK: Record<TaskPriority, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};

/** Coerce anything to a priority; unknown / missing => 'none'. */
export function normalizePriority(value: unknown): TaskPriority {
  const s = String(value ?? '').trim().toLowerCase();
  return (TASK_PRIORITIES as readonly string[]).includes(s) ? (s as TaskPriority) : 'none';
}

export function taskPriority(task: { priority?: unknown } | null | undefined): TaskPriority {
  return normalizePriority(task?.priority);
}

// ---------------------------------------------------------------------------
// Statuses

export interface TaskStatusDef {
  key: string;
  label: string;
  /** A closed status counts as finished for overdue / dueSoon / myTasks. */
  closed?: boolean;
}

export const DEFAULT_TASK_STATUSES: readonly TaskStatusDef[] = [
  { key: 'todo', label: 'To do' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'done', label: 'Done', closed: true },
];

/**
 * A holon's status list: its own `taskStatuses` setting when it is a valid
 * non-empty list, else the defaults. Invalid entries are dropped, duplicates
 * keep their first spelling.
 */
export function resolveTaskStatuses(settings?: unknown): TaskStatusDef[] {
  const raw = (settings as { taskStatuses?: unknown } | null | undefined)?.taskStatuses;
  if (!Array.isArray(raw)) return DEFAULT_TASK_STATUSES.map((s) => ({ ...s }));
  const seen = new Set<string>();
  const out: TaskStatusDef[] = [];
  for (const item of raw) {
    const key = String((item as TaskStatusDef)?.key ?? '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const label = String((item as TaskStatusDef)?.label ?? '').trim() || key;
    out.push({ key, label, ...((item as TaskStatusDef)?.closed ? { closed: true } : {}) });
  }
  return out.length ? out : DEFAULT_TASK_STATUSES.map((s) => ({ ...s }));
}

/** The task's workflow status key; falls back to the first status ('todo'). */
export function taskWorkflowStatus(
  task: { workflowStatus?: unknown } | null | undefined,
  statuses: readonly TaskStatusDef[] = DEFAULT_TASK_STATUSES,
): string {
  const key = String(task?.workflowStatus ?? '');
  return statuses.some((s) => s.key === key) ? key : (statuses[0]?.key ?? 'todo');
}

/**
 * True once the task is finished: lifecycle completed/cancelled, a `completed`
 * stamp, or a closed workflow status. Never throws on partial records.
 */
export function isTaskClosed(
  task: Partial<Quest> | null | undefined,
  statuses: readonly TaskStatusDef[] = DEFAULT_TASK_STATUSES,
): boolean {
  if (!task) return false;
  if (task.status === 'completed' || task.status === 'cancelled') return true;
  if (task.completed) return true;
  const key = String(task.workflowStatus ?? '');
  return statuses.some((s) => s.key === key && s.closed);
}

// ---------------------------------------------------------------------------
// Assignees

export function taskAssignees(task: { assignees?: unknown } | null | undefined): string[] {
  const raw = task?.assignees;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const a of raw) {
    const id = String(a ?? '').trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

export function assignTask(task: Quest, userId: string | number): Quest {
  const id = String(userId).trim();
  const current = taskAssignees(task);
  if (!id || current.includes(id)) return { ...task, assignees: current };
  return { ...task, assignees: [...current, id] };
}

export function unassignTask(task: Quest, userId: string | number): Quest {
  const id = String(userId);
  return { ...task, assignees: taskAssignees(task).filter((a) => a !== id) };
}

/** Replace the whole assignee list (normalised, de-duplicated). */
export function setAssignees(task: Quest, userIds: Array<string | number>): Quest {
  return { ...task, assignees: taskAssignees({ assignees: userIds }) };
}

// ---------------------------------------------------------------------------
// Due dates

/**
 * The instant a task falls due, or null when undated. A bare date is due at
 * the END of that local day (23:59:59.999), so "due today" is not overdue at
 * 09:00; a timed value is due at that instant.
 */
export function dueAt(task: { dueDate?: unknown } | null | undefined): Date | null {
  const raw = task?.dueDate;
  const d = parseInstant(raw);
  if (!d) return null;
  if (isTimedValue(raw)) return d;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

function toMs(now: Date | number): number {
  return now instanceof Date ? now.getTime() : now;
}

export function isOverdue(
  task: Partial<Quest> | null | undefined,
  now: Date | number = Date.now(),
  statuses?: readonly TaskStatusDef[],
): boolean {
  if (!task || isTaskClosed(task, statuses)) return false;
  const due = dueAt(task);
  return !!due && due.getTime() < toMs(now);
}

/** Due within `withinMs` from now (default 24 h) and not yet overdue. */
export function isDueSoon(
  task: Partial<Quest> | null | undefined,
  now: Date | number = Date.now(),
  withinMs = 24 * 3_600_000,
  statuses?: readonly TaskStatusDef[],
): boolean {
  if (!task || isTaskClosed(task, statuses)) return false;
  const due = dueAt(task);
  if (!due) return false;
  const t = toMs(now);
  return due.getTime() >= t && due.getTime() - t <= withinMs;
}

export function overdueTasks(
  tasks: readonly Quest[],
  now: Date | number = Date.now(),
  statuses?: readonly TaskStatusDef[],
): Quest[] {
  return tasks.filter((t) => isOverdue(t, now, statuses));
}

export function dueSoonTasks(
  tasks: readonly Quest[],
  now: Date | number = Date.now(),
  withinMs?: number,
  statuses?: readonly TaskStatusDef[],
): Quest[] {
  return tasks.filter((t) => isDueSoon(t, now, withinMs, statuses));
}

// ---------------------------------------------------------------------------
// Filter / sort / mine

export interface TaskFilter {
  assignee?: string | number;
  priority?: TaskPriority | TaskPriority[];
  projectId?: string;
  workflowStatus?: string;
  /** true => only closed, false => only open, undefined => both. */
  closed?: boolean;
  overdue?: boolean;
  dueSoon?: boolean;
  /** Case-insensitive substring on title + description. */
  text?: string;
  now?: Date | number;
  statuses?: readonly TaskStatusDef[];
}

export function filterTasks(tasks: readonly Quest[], f: TaskFilter = {}): Quest[] {
  const now = f.now ?? Date.now();
  const prios = f.priority === undefined ? null : ([] as TaskPriority[]).concat(f.priority);
  const text = f.text?.trim().toLowerCase();
  const assignee = f.assignee == null ? null : String(f.assignee);
  return tasks.filter((t) => {
    if (assignee && !taskAssignees(t).includes(assignee)) return false;
    if (prios && !prios.includes(taskPriority(t))) return false;
    if (f.projectId !== undefined && (t.projectId ?? '') !== f.projectId) return false;
    if (
      f.workflowStatus !== undefined &&
      taskWorkflowStatus(t, f.statuses) !== f.workflowStatus
    )
      return false;
    if (f.closed !== undefined && isTaskClosed(t, f.statuses) !== f.closed) return false;
    if (f.overdue !== undefined && isOverdue(t, now, f.statuses) !== f.overdue) return false;
    if (f.dueSoon !== undefined && isDueSoon(t, now, undefined, f.statuses) !== f.dueSoon)
      return false;
    if (text) {
      const hay = `${t.title ?? ''} ${t.description ?? ''}`.toLowerCase();
      if (!hay.includes(text)) return false;
    }
    return true;
  });
}

export type TaskSortKey = 'due' | 'priority' | 'created' | 'title';

/**
 * Sorted copy. `due`: soonest first, undated last. `priority`: urgent first.
 * Ties fall back to due date then title so the order is stable.
 */
export function sortTasks(tasks: readonly Quest[], key: TaskSortKey = 'due'): Quest[] {
  const dueMs = (t: Quest) => dueAt(t)?.getTime() ?? Number.POSITIVE_INFINITY;
  const cmpDue = (a: Quest, b: Quest) => {
    const x = dueMs(a);
    const y = dueMs(b);
    return x === y ? 0 : x < y ? -1 : 1;
  };
  const cmpTitle = (a: Quest, b: Quest) =>
    String(a.title ?? '').localeCompare(String(b.title ?? ''));
  const createdMs = (t: Quest) => parseInstant(t.created)?.getTime() ?? 0;
  return [...tasks].sort((a, b) => {
    let c = 0;
    if (key === 'priority') c = PRIORITY_RANK[taskPriority(b)] - PRIORITY_RANK[taskPriority(a)];
    else if (key === 'due') c = cmpDue(a, b);
    else if (key === 'created') c = createdMs(b) - createdMs(a);
    else c = cmpTitle(a, b);
    return c || cmpDue(a, b) || cmpTitle(a, b);
  });
}

/**
 * Open tasks assigned to `userId` (or where they are a participant, when
 * `includeParticipating`), soonest due first.
 */
export function myTasks(
  tasks: readonly Quest[],
  userId: string | number,
  opts: { includeParticipating?: boolean; statuses?: readonly TaskStatusDef[] } = {},
): Quest[] {
  const id = String(userId);
  const mine = tasks.filter((t) => {
    if (isTaskClosed(t, opts.statuses)) return false;
    if (taskAssignees(t).includes(id)) return true;
    return (
      !!opts.includeParticipating &&
      Array.isArray(t.participants) &&
      t.participants.some((p) => p?.id != null && String(p.id) === id)
    );
  });
  return sortTasks(mine, 'due');
}

// ---------------------------------------------------------------------------
// Field patch (the single write edge used by every UI)

export interface TaskWorkPatch {
  assignees?: Array<string | number>;
  priority?: string;
  /** '' clears. */
  dueDate?: string;
  projectId?: string;
  workflowStatus?: string;
}

/** Apply a validated work-field patch. Unknown priorities / bad dates throw. */
export function applyTaskWorkPatch(
  task: Quest,
  patch: TaskWorkPatch,
  statuses: readonly TaskStatusDef[] = DEFAULT_TASK_STATUSES,
): Quest {
  const next: Quest = { ...task };
  if (patch.assignees !== undefined) next.assignees = taskAssignees({ assignees: patch.assignees });
  if (patch.priority !== undefined) {
    const p = String(patch.priority).trim().toLowerCase();
    if (!(TASK_PRIORITIES as readonly string[]).includes(p))
      throw new Error(`Unknown priority "${patch.priority}" (use ${TASK_PRIORITIES.join('/')}).`);
    next.priority = p as TaskPriority;
  }
  if (patch.dueDate !== undefined) {
    const v = String(patch.dueDate).trim();
    if (v && !parseInstant(v)) throw new Error(`Invalid dueDate "${patch.dueDate}".`);
    next.dueDate = v;
  }
  if (patch.projectId !== undefined) next.projectId = String(patch.projectId).trim();
  if (patch.workflowStatus !== undefined) {
    const k = String(patch.workflowStatus).trim();
    if (!statuses.some((s) => s.key === k))
      throw new Error(`Unknown status "${k}" (use ${statuses.map((s) => s.key).join('/')}).`);
    next.workflowStatus = k;
  }
  return next;
}
