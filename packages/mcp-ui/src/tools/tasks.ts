// Thin MCP wrappers around @holons/core/tasks. `task_get` is the only tool
// that isn't a direct re-export — core has no read helper, so we go through
// HoloSphere.get directly.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  applyTaskCompletion,
  createTask,
  createMarketItem,
  findDependencyCycle,
  executeCompletionPlan,
  planTaskCompletion,
  saveTaskToHolon,
  saveTasksToHolon,
  appreciateCard,
  unappreciateCard,
  toggleAppreciate,
  applyTaskWorkPatch,
  assignTask,
  unassignTask,
  assignmentEvents,
  resolveTaskStatuses,
  TASK_PRIORITIES,
  NOTE_TYPES,
  QUEST_FREQUENCIES,
  setQuestFrequency,
  isRecurring,
  applyOccurrenceCompletion,
  nextOpenOccurrence,
  planOccurrenceCompletion,
  editDependency,
  canDeleteTask,
  deleteTaskWithCascade,
  toggleStopper,
  logTimeOnCard,
  mayCompleteCard,
  type CardChange,
  type QuestFrequency,
  type Quest,
  type QuestParticipant,
  type MarketItemKind,
} from '@holons/core/tasks';
import { readHolonSettings } from '@holons/core/settings';
import { REAEventStore } from '@holons/core/rea';
import { DEFAULT_EQUATION, loadEquation } from '@holons/core/scoring';
import {
  TASK_ADD_PARTICIPANT,
  TASK_COMPLETE,
  TASK_CREATE,
  TASK_REMOVE_PARTICIPANT,
  TASK_TOGGLE_PARTICIPANT,
  TASK_ADD_HOST,
  TASK_REMOVE_HOST,
  TASK_LOCK,
  TASK_UNLOCK,
  TASK_SHARE,
  TASK_UNSHARE,
  TASK_UPDATE,
  describeChange,
  fuzzyFindByTitle,
} from '@holons/core/actions';
import { buildScheduleFields } from '@holons/core/tasks';
import type { ToolDeps } from './index.js';
import { legacyScheduleToFields, runAction, toZod } from './catalogue.js';

// 'task'/'quest' land on the task board; 'bounty' and the note types
// (Telegram's /idea, /note, /question …) are kept as cards but core's
// questKind files them under 'other' — never an open task, never on the calendar.
const CREATABLE_TYPES = ['task', 'quest', 'bounty', ...NOTE_TYPES] as const;
const TASK_TYPE = z.enum(CREATABLE_TYPES);
const TYPE_DESCRIPTION =
  "Card type. 'task' (default) and 'quest' are work on the task board. 'bounty' and the note types (idea, note, question, insight, feedback, …) are stored as cards in the same lens but never show as open tasks or on the calendar.";

const FREQUENCY = z
  .enum(QUEST_FREQUENCIES)
  .describe(
    'Repeat the task at this cadence, counted from its scheduled start (date/when). A recurring task is ONE record; each occurrence is expanded on read and ticked off separately by task_complete.',
  );

// Work-management fields shared by task_create / task_update (see
// @holons/core/tasks work.ts for the meaning of each).
const WORK_FIELDS = {
  assignees: z.array(z.string()).optional().describe('Member ids responsible for the task.'),
  priority: z.enum(TASK_PRIORITIES).optional(),
  dueDate: z
    .string()
    .optional()
    .describe('YYYY-MM-DD (due end of that day) or ISO instant. Empty string clears.'),
  projectId: z.string().optional(),
  workflowStatus: z
    .string()
    .optional()
    .describe("Key from the holon's task statuses (default: todo/in_progress/blocked/done)."),
};

async function holonStatuses(deps: ToolDeps, holon: string) {
  try {
    const hs = await deps.getHoloSphere();
    return resolveTaskStatuses(await readHolonSettings(hs as never, holon));
  } catch {
    return resolveTaskStatuses();
  }
}

function workPatch(args: {
  assignees?: string[];
  priority?: string;
  dueDate?: string;
  projectId?: string;
  workflowStatus?: string;
}) {
  const { assignees, priority, dueDate, projectId, workflowStatus } = args;
  return { assignees, priority, dueDate, projectId, workflowStatus };
}

// --- helpers -------------------------------------------------------------

function ok(payload: unknown) {
  return {
    content: [
      { type: 'text' as const, text: JSON.stringify(payload, null, 2) },
    ],
  };
}

function fail(message: string, extra?: Record<string, unknown>) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          { success: false, error: message, ...(extra ?? {}) },
          null,
          2,
        ),
      },
    ],
  };
}

function actorAsInitiator(actor: { id: string | number; first_name?: string; username?: string }): Quest['initiator'] {
  return {
    id: actor.id,
    username: actor.username,
    firstName: actor.first_name,
  };
}

function actorAsParticipant(actor: { id: string | number; first_name?: string; username?: string }): QuestParticipant {
  return {
    id: actor.id != null ? String(actor.id) : undefined,
    username: actor.username,
    firstName: actor.first_name,
  };
}

// Telegram-native data carries numeric ids; MCP callers may pass them as
// strings. Coerce to string at the write boundary so participant/appreciation
// lookups in the web UI (which match by `String(id) === String(other)`) stay
// consistent regardless of source.
function normalizeParticipant(user: QuestParticipant): QuestParticipant {
  if (user.id == null) return user;
  return { ...user, id: String(user.id) };
}

/**
 * Build the canonical participant record the UIs expect —
 * { id, username, firstName, lastName } — from whatever the caller passed
 * (often just an id or a username). Missing fields are filled from the
 * holon's `users` lens, whose profiles carry snake_case first_name/last_name.
 */
async function resolveParticipant(
  deps: ToolDeps,
  holon: string,
  user: QuestParticipant,
): Promise<QuestParticipant> {
  const out = normalizeParticipant(user);
  const complete =
    out.id && out.username && out.firstName !== undefined && out.lastName !== undefined;
  if (complete) return out;

  const hs = await deps.getHoloSphere();
  const profiles = ((await hs.getAll(holon, 'users')) ?? []) as Array<
    Record<string, unknown>
  >;
  const match = profiles.find(
    (p) =>
      (out.id != null && String(p.id) === String(out.id)) ||
      (out.username &&
        String(p.username ?? '').toLowerCase() === String(out.username).toLowerCase()),
  );
  if (!match) return out;
  return {
    ...out,
    id: String(out.id ?? match.id),
    username: out.username ?? (match.username as string | undefined),
    firstName: out.firstName ?? (match.first_name as string | undefined) ?? '',
    lastName: out.lastName ?? (match.last_name as string | undefined) ?? '',
  };
}

// Match the web UI's generateId() exactly: base36 ms + 3 base36 random chars,
// NO underscores. The Telegram bot parses callback_data by splitting on `_`,
// so any underscore in a task id makes the bot misroute or drop it (which
// also hides the task from the web UI's task lists indirectly).
// See apps/web/src/components/Tasks.svelte:480.
export function shortTaskId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

const userSchema = z
  .object({
    id: z.union([z.string(), z.number()]).optional(),
    username: z.string().optional(),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    role: z.string().optional(),
  })
  .passthrough();

/** Run one of core's card functions on the live card and save what it says. */
async function changeCard(
  deps: ToolDeps,
  holon: string,
  taskId: string,
  user: QuestParticipant,
  act: typeof appreciateCard,
) {
  if (user.id == null) return fail('No such member in this holon.', { holon, user });
  const hs = await deps.getHoloSphere();
  const existing = await hs.get(holon, 'quests', taskId);
  if (!existing) return fail('Task not found.', { holon, taskId });
  const { quest, changed }: CardChange = await act(hs, holon, existing as Quest, user);
  if (changed && !(await saveTaskToHolon(hs, holon, quest))) return fail('Save failed.', { holon, taskId });
  return ok({ success: true, task: quest });
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? Object.values(v) : []);

type Found<T> = T | { error: string; extra?: Record<string, unknown> };

/** A task among `quests` by exact id, else by title (core's fuzzy title match). */
function resolveTaskRef(ref: string, quests: Quest[]): Found<{ id: string }> {
  const exact = quests.find((q) => String(q.id) === String(ref));
  if (exact) return { id: String(exact.id) };
  const found = fuzzyFindByTitle(ref, quests as Array<Record<string, unknown>>);
  if (!found) return { error: `No task matches "${ref}".` };
  if ('candidates' in found) return { error: `Several tasks match "${ref}" — pass its id.`, extra: { candidates: found.candidates } };
  return { id: found.id };
}

/** The live record a tool acts on: by taskId, or by taskRef (its title as spoken). */
async function findTask(
  hs: any,
  holon: string,
  taskId?: string,
  taskRef?: string,
): Promise<Found<{ task: Quest }>> {
  let id = taskId;
  if (!id && taskRef) {
    const all = asList(await hs.getAll(holon, 'quests')).filter((q) => q && !(q as Quest)._deleted) as Quest[];
    const ref = resolveTaskRef(taskRef, all);
    if ('error' in ref) return { error: ref.error, extra: { holon, ...ref.extra } };
    id = ref.id;
  }
  if (!id) return { error: 'taskId or taskRef is required.' };
  const task = (await hs.get(holon, 'quests', id)) as Quest | null;
  if (!task || task._deleted) return { error: 'Task not found.', extra: { holon, taskId: id } };
  return { task: { ...task, id: task.id ?? id } };
}

// --- registration --------------------------------------------------------

export function registerTasksTools(server: McpServer, deps: ToolDeps): void {
  // task_create — build a Quest via createTask, optionally persist. The
  // argument shape is the shared catalogue's (local date/time fields) plus
  // the MCP extras: an explicit id, type, dependencies, ISO when/until,
  // and `persist`.
  server.registerTool(
    'task_create',
    {
      description:
        'Create a new task/quest record for a holon. Wraps @holons/core/tasks createTask. A short id is generated automatically if `id` is omitted. Pass persist:true to write it to HoloSphere under the "quests" bucket.',
      inputSchema: toZod(TASK_CREATE, {
        orderIndex: z.number().int().optional(),
        id: z.string().optional().describe('Override the auto-generated short id.'),
        type: TASK_TYPE.optional().describe(TYPE_DESCRIPTION),
        frequency: FREQUENCY.optional(),
        when: z.string().optional().describe('Scheduled start, ISO 8601 (alternative to date/time).'),
        until: z.string().optional().describe('Scheduled end, ISO 8601 (alternative to endDate/endTime).'),
        dependencies: z
          .array(z.string())
          .optional()
          .describe('Ids of tasks this one depends on (predecessors). Pass an explicit `id` per task so dependents can reference them.'),
        ...WORK_FIELDS,
        persist: z.boolean().optional().describe('If true, write the new Quest to HoloSphere under (holon, "quests").'),
      }),
    },
    async (args) => {
      try {
        const actor = deps.resolveActor();
        let task = createTask({
          holonId: args.holon,
          initiator: actorAsInitiator(actor),
          title: args.title,
          type: args.type,
          category: args.category,
          dependencies: args.dependencies,
        });
        task.id = args.id ?? shortTaskId();
        if (args.description !== undefined) task.description = args.description;
        if (args.orderIndex !== undefined) task.orderIndex = args.orderIndex;
        const fields = legacyScheduleToFields(args as Record<string, unknown>);
        if (fields.date) {
          Object.assign(
            task,
            buildScheduleFields({
              startDate: String(fields.date),
              startTime: fields.time ? String(fields.time) : '',
              endDate: fields.endDate ? String(fields.endDate) : '',
              endTime: fields.endTime ? String(fields.endTime) : '',
            }),
          );
        } else {
          if (args.when !== undefined) task.when = args.when;
          if (args.until !== undefined) task.until = args.until;
        }
        const work = workPatch(args);
        if (Object.values(work).some((v) => v !== undefined)) {
          task = applyTaskWorkPatch(task, work, await holonStatuses(deps, args.holon));
        }
        if (args.frequency) task = { ...task, ...setQuestFrequency(task, args.frequency) };

        const hs = await deps.getHoloSphere();

        // Keep the dependency graph acyclic so it stays a top→bottom sequence.
        if (args.dependencies && args.dependencies.length > 0) {
          let existing: Quest[] = [];
          if (typeof hs.getAll === 'function') {
            existing = ((await hs.getAll(args.holon, 'quests')) ?? []) as Quest[];
          }
          const graph = [
            ...existing.filter((q) => String(q?.id) !== String(task.id)),
            task,
          ];
          const cycle = findDependencyCycle(graph);
          if (cycle && cycle.includes(String(task.id))) {
            return fail(
              'Refusing to create task: its dependencies would form a cycle.',
              { holon: args.holon, taskId: task.id, cycle },
            );
          }
        }

        let persisted = false;
        if (args.persist) {
          persisted = await saveTaskToHolon(hs, args.holon, task);
        }
        return ok({
          success: true,
          persisted,
          task,
          ...(args.frequency && !isRecurring(task)
            ? { warning: 'frequency is set but the task has no scheduled start: it will not repeat until it gets a date.' }
            : {}),
        });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // tasks_create_batch — build many tasks/quests in one call, cycle-checked.
  server.registerTool(
    'tasks_create_batch',
    {
      description:
        'Create multiple tasks/quests in one call. Accepts a JSON-encoded array of task inputs; each is built via @holons/core/tasks createTask with the configured actor as initiator. Ids are auto-generated when omitted — pass an explicit `id` for any task that others depend on. The whole batch (plus existing persisted quests when persist=true) is checked for dependency cycles and rejected atomically if a new task would form one. Pass persist:true to write them under (holon, "quests").',
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        tasks: z
          .string()
          .describe(
            'JSON-encoded array of task inputs: [{ title, id?, description?, type?, category?, when?, until?, orderIndex?, dependencies?: string[] }]. type: "task" (default) | "quest" | "bounty" | a note type (' + NOTE_TYPES.join(', ') + '); only task/quest show as open tasks. An unknown type falls back to "task".',
          ),
        persist: z
          .boolean()
          .optional()
          .describe('If true, write each new Quest under (holon, "quests").'),
      },
    },
    async (args) => {
      try {
        let parsed: unknown;
        try {
          parsed = JSON.parse(args.tasks);
        } catch (err) {
          return fail(`Invalid JSON for 'tasks': ${(err as Error).message}`);
        }
        if (!Array.isArray(parsed)) {
          return fail("'tasks' must decode to a JSON array of task inputs.");
        }
        if (parsed.length === 0) return fail("'tasks' is empty.");

        const initiator = actorAsInitiator(deps.resolveActor());
        const allowedTypes: readonly string[] = CREATABLE_TYPES;
        const built: Quest[] = parsed.map((raw) => {
          const t = (raw ?? {}) as Record<string, unknown>;
          const title = String(t.title ?? '').trim();
          if (!title) throw new Error('Every task needs a non-empty title.');
          const type =
            typeof t.type === 'string' && allowedTypes.includes(t.type)
              ? (t.type as Quest['type'])
              : undefined;
          const task = createTask({
            holonId: args.holon,
            initiator,
            title,
            type,
            category: typeof t.category === 'string' ? t.category : undefined,
            dependencies: Array.isArray(t.dependencies)
              ? t.dependencies.map(String)
              : undefined,
          });
          task.id = typeof t.id === 'string' && t.id ? t.id : shortTaskId();
          if (typeof t.description === 'string') task.description = t.description;
          if (typeof t.orderIndex === 'number') task.orderIndex = t.orderIndex;
          if (typeof t.when === 'string') task.when = t.when;
          if (typeof t.until === 'string') task.until = t.until;
          return task;
        });

        const ids = built.map((t) => String(t.id));
        const dupes = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
        if (dupes.length > 0) {
          return fail(`Duplicate task ids in batch: ${dupes.join(', ')}.`);
        }

        const hs = await deps.getHoloSphere();
        // Cycle-check against existing persisted quests too, so the batch can't
        // close a loop through tasks already in the holon.
        let existing: Quest[] = [];
        if (args.persist && typeof hs.getAll === 'function') {
          const newIds = new Set(ids);
          existing = (((await hs.getAll(args.holon, 'quests')) ?? []) as Quest[]).filter(
            (q) => q?.id != null && !newIds.has(String(q.id)),
          );
        }
        const cycle = findDependencyCycle([...existing, ...built]);
        if (cycle && cycle.some((id) => ids.includes(id))) {
          return fail('Refusing to create batch: dependencies would form a cycle.', {
            cycle,
          });
        }

        let persisted = 0;
        if (args.persist) {
          persisted = await saveTasksToHolon(hs, args.holon, built);
        }
        return ok({ success: true, requested: built.length, persisted, tasks: built });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // marketplace_items_create_batch — create offers / requests / needs in bulk.
  server.registerTool(
    'marketplace_items_create_batch',
    {
      description:
        'Create multiple marketplace items (offers / requests / needs) in one call. Each is built via @holons/core/tasks createMarketItem and shares the "quests" lens with tasks. Pass persist:true to write them under (holon, "quests").',
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        items: z
          .string()
          .describe(
            'JSON-encoded array: [{ kind:("offer"|"request"|"need"), title, id?, description?, itemType?("good"|"service"), transactionTypes?: string[], tags?: string[], expiresAt?: number(ms epoch), category? }].',
          ),
        persist: z
          .boolean()
          .optional()
          .describe('If true, write each new item under (holon, "quests").'),
      },
    },
    async (args) => {
      try {
        let parsed: unknown;
        try {
          parsed = JSON.parse(args.items);
        } catch (err) {
          return fail(`Invalid JSON for 'items': ${(err as Error).message}`);
        }
        if (!Array.isArray(parsed)) {
          return fail("'items' must decode to a JSON array.");
        }
        if (parsed.length === 0) return fail("'items' is empty.");

        const initiator = actorAsInitiator(deps.resolveActor());
        const kinds = ['offer', 'request', 'need'];
        const built: Quest[] = parsed.map((raw) => {
          const m = (raw ?? {}) as Record<string, unknown>;
          const title = String(m.title ?? '').trim();
          if (!title) throw new Error('Every marketplace item needs a non-empty title.');
          const kind = String(m.kind ?? '');
          if (!kinds.includes(kind)) {
            throw new Error(`Invalid kind "${kind}" — expected offer | request | need.`);
          }
          const item = createMarketItem({
            holonId: args.holon,
            initiator,
            kind: kind as MarketItemKind,
            title,
            description: typeof m.description === 'string' ? m.description : undefined,
            itemType:
              m.itemType === 'good' || m.itemType === 'service' ? m.itemType : undefined,
            transactionTypes: Array.isArray(m.transactionTypes)
              ? m.transactionTypes.map(String)
              : undefined,
            tags: Array.isArray(m.tags) ? m.tags.map(String) : undefined,
            expiresAt: typeof m.expiresAt === 'number' ? m.expiresAt : undefined,
            category: typeof m.category === 'string' ? m.category : undefined,
          });
          item.id = typeof m.id === 'string' && m.id ? m.id : shortTaskId();
          return item;
        });

        let persisted = 0;
        if (args.persist) {
          const hs = await deps.getHoloSphere();
          persisted = await saveTasksToHolon(hs, args.holon, built);
        }
        return ok({ success: true, requested: built.length, persisted, items: built });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // task_update — through the shared catalogue: resolve (id, or title as
  // spoken), stage the change, apply it to the fresh record. Legacy ISO
  // when/until are accepted and translated to the local date/time fields.
  // The MCP extras (orderIndex, work fields, frequency, one dependency
  // added/removed) are applied after, through core, and saved once; a call
  // carrying only extras skips the catalogue step.
  const catalogueFields = new Set(
    TASK_UPDATE.fields.map((f) => f.name).filter((n) => !['holon', 'taskId', 'taskRef'].includes(n)),
  );
  catalogueFields.add('when');
  catalogueFields.add('until');
  server.registerTool(
    'task_update',
    {
      description:
        'Update fields of an existing task/quest and persist it: title, description, category, schedule (date/time local fields, or ISO when/until). A bare time keeps the task on its day; the end moves with the start. Name the task by exact taskId, or by taskRef (its title as spoken). Only the fields passed are changed. ' +
        'Also: frequency makes the task repeat (daily … yearly, counted from its scheduled start; "none" or null stops it repeating — past ticked-off occurrences are kept); addDependency / removeDependency make this task wait (or stop waiting) on another task, given by id or exact-enough title — adding refuses unknown tasks, the task itself, and anything that would form a dependency cycle.',
      inputSchema: toZod(TASK_UPDATE, {
        when: z.string().optional().describe('New scheduled start, ISO 8601 (alternative to date/time).'),
        until: z.string().optional().describe('New scheduled end, ISO 8601 (alternative to endDate/endTime).'),
        orderIndex: z.number().int().optional(),
        frequency: z
          .enum([...QUEST_FREQUENCIES, 'none'])
          .nullable()
          .optional()
          .describe('Repeat cadence, counted from the scheduled start. "none" or null stops repeating.'),
        addDependency: z
          .string()
          .optional()
          .describe('Id (or title) of a task this one must wait on. Added after its existing dependencies.'),
        removeDependency: z
          .string()
          .optional()
          .describe('Id (or title) of a dependency to drop from this task.'),
        ...WORK_FIELDS,
      }),
    },
    async (args) => {
      try {
        const {
          orderIndex,
          assignees,
          priority,
          dueDate,
          projectId,
          workflowStatus,
          frequency,
          addDependency,
          removeDependency,
          ...rest
        } = args;
        const hs = await deps.getHoloSphere();
        const viaCatalogue = Object.entries(rest).some(([k, v]) => catalogueFields.has(k) && v !== undefined);

        let task: Quest;
        let change: string | undefined;
        if (viaCatalogue) {
          const run = await runAction(deps, 'task_update', rest as Record<string, unknown>);
          if (!run.ok) return fail(run.error, run.extra);
          task = run.task;
          change = describeChange(run.change);
        } else {
          const found = await findTask(hs, args.holon, args.taskId, args.taskRef);
          if ('error' in found) return fail(found.error, found.extra);
          task = found.task;
        }

        const work = workPatch({ assignees, priority, dueDate, projectId, workflowStatus });
        const hasWork = Object.values(work).some((v) => v !== undefined);
        const hasDeps = addDependency !== undefined || removeDependency !== undefined;
        if (!viaCatalogue && orderIndex === undefined && !hasWork && frequency === undefined && !hasDeps) {
          return fail('Nothing to change: pass at least one field to update.');
        }
        if (orderIndex === undefined && !hasWork && frequency === undefined && !hasDeps) {
          return ok({ success: true, change, task });
        }

        const before = task;
        if (orderIndex !== undefined) task = { ...task, orderIndex };
        if (hasWork) task = applyTaskWorkPatch(task, work, await holonStatuses(deps, args.holon));
        if (frequency !== undefined) {
          const next: QuestFrequency | null = frequency === null || frequency === 'none' ? null : frequency;
          task = { ...task, ...setQuestFrequency(task, next) };
        }
        if (hasDeps) {
          const all = asList(await hs.getAll(args.holon, 'quests')).filter(
            (q) => q && !(q as Quest)._deleted && String((q as Quest).id) !== String(task.id),
          ) as Quest[];
          for (const [ref, mode] of [
            [removeDependency, 'remove'],
            [addDependency, 'add'],
          ] as const) {
            if (ref === undefined) continue;
            const depId = resolveTaskRef(ref, [...all, task]);
            if ('error' in depId) return fail(depId.error, depId.extra);
            const edited = editDependency([...all, task], String(task.id), depId.id, mode);
            if (!edited.ok) {
              const why =
                edited.reason === 'cycle'
                  ? 'it would form a dependency cycle'
                  : edited.reason === 'self'
                    ? 'a task cannot depend on itself'
                    : 'no such task in this holon';
              return fail(`Cannot ${mode} dependency "${ref}": ${why}.`, { holon: args.holon, taskId: task.id });
            }
            task = edited.task;
          }
        }
        if (!(await saveTaskToHolon(hs, args.holon, task))) return fail('Save failed.');
        const actor = deps.resolveActor();
        return ok({
          success: true,
          ...(change ? { change } : {}),
          task,
          ...(hasWork ? { events: assignmentEvents(args.holon, before, task, { by: actor.id }) } : {}),
          ...(frequency && frequency !== 'none' && !isRecurring(task)
            ? { warning: 'frequency is set but the task has no scheduled start: it will not repeat until it gets a date.' }
            : {}),
        });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // task_assign — add or remove one assignee; reports the task.assigned
  // events a notifications consumer would act on.
  server.registerTool(
    'task_assign',
    {
      description:
        'Assign a member to a task (or remove them with unassign:true). Assignees are asked to do the work; unlike task_add_participant they are not credited for it. Returns the task.assigned events produced.',
      inputSchema: {
        holon: z.string(),
        taskId: z.string(),
        userId: z.string().describe('Member id to assign.'),
        unassign: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        const before = (await hs.get(args.holon, 'quests', args.taskId)) as Quest | null;
        if (!before) return fail('Task not found.', { holon: args.holon, taskId: args.taskId });
        const after = args.unassign
          ? unassignTask(before, args.userId)
          : assignTask(before, args.userId);
        const saved = await saveTaskToHolon(hs, args.holon, after);
        if (!saved) return fail('Save failed.', { holon: args.holon, taskId: args.taskId });
        const actor = deps.resolveActor();
        return ok({
          success: true,
          task: after,
          events: assignmentEvents(args.holon, before, after, { by: actor.id }),
        });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // task_get — fetch a single Quest by id from HoloSphere.
  server.registerTool(
    'task_get',
    {
      description:
        'Fetch a single task/quest by id from HoloSphere via get(holon, "quests", taskId).',
      inputSchema: {
        holon: z.string(),
        taskId: z.string(),
      },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        if (typeof hs.get !== 'function') {
          return fail('HoloSphere instance does not expose a `get` method.');
        }
        const task = await hs.get(args.holon, 'quests', args.taskId);
        return ok({ success: true, task: task ?? null });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // tasks_save — persist a batch of Quests via saveTasksToHolon.
  server.registerTool(
    'tasks_save',
    {
      description:
        'Persist a batch of tasks to a holon. Accepts a JSON-encoded array of Quest objects. Wraps @holons/core/tasks saveTasksToHolon.',
      inputSchema: {
        holon: z.string(),
        tasks: z
          .string()
          .describe('JSON-encoded array of Quest objects.'),
      },
    },
    async (args) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(args.tasks);
      } catch (err) {
        return fail(`Invalid JSON for 'tasks': ${(err as Error).message}`);
      }
      if (!Array.isArray(parsed)) {
        return fail("'tasks' must decode to a JSON array of Quest objects.");
      }
      try {
        const hs = await deps.getHoloSphere();
        const saved = await saveTasksToHolon(hs, args.holon, parsed as Quest[]);
        return ok({ success: true, requested: parsed.length, saved });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // Participants — through the shared catalogue. `user` may carry an exact
  // id, a handle, or a name as spoken (resolved against the holon's users
  // lens); omitted, it is the configured actor. Legacy camelCase
  // firstName/lastName and a bare `userId` are still accepted.
  const participantTool = (
    spec: typeof TASK_ADD_PARTICIPANT,
    description: string,
    legacy: boolean,
  ) =>
    server.registerTool(
      spec.name,
      {
        description,
        inputSchema: toZod(
          spec,
          legacy
            ? {
                userId: z
                  .union([z.string(), z.number()])
                  .optional()
                  .describe('Legacy: user id to remove. Prefer user.id.'),
              }
            : {},
        ),
      },
      async (args) => {
        try {
          const { userId, ...rest } = args as Record<string, unknown> & { userId?: string | number };
          const input = { ...rest } as Record<string, unknown>;
          if (userId != null && !input.user) input.user = { id: String(userId) };
          const run = await runAction(deps, spec.name, input);
          if (!run.ok) return fail(run.error, run.extra);
          return ok({ success: true, change: describeChange(run.change), task: run.task });
        } catch (err) {
          return fail((err as Error).message);
        }
      },
    );

  participantTool(
    TASK_ADD_PARTICIPANT,
    "Add a user to a task's participants. Defaults to the configured actor when `user` is omitted. Refuses if the user already takes part.",
    false,
  );
  participantTool(
    TASK_REMOVE_PARTICIPANT,
    "Remove a user from a task's participants (by user.id, user.username, or user.name).",
    true,
  );
  participantTool(
    TASK_TOGGLE_PARTICIPANT,
    "Toggle a user's membership in a task's participants. Defaults to the configured actor when `user` is omitted.",
    false,
  );
  // Hosts — events only. When named, they get the credit instead of the participants.
  participantTool(
    TASK_ADD_HOST,
    "Name a user as a host of a calendar event (a quest of type 'event'). When an event names hosts they get the credit for it (completion + appreciation); with none, every participant is credited. Refuses on anything that is not an event.",
    false,
  );
  participantTool(TASK_REMOVE_HOST, "Remove a user from a calendar event's hosts.", false);

  // Privacy — through the shared catalogue: a card is locked (sealed on the
  // relays, read by the holon's members and the holons it is shared with) or
  // unlocked, and shared with a holon named as the user said it (a partner by
  // name, or an exact holon id). No key crosses this API.
  const privacyTool = (spec: typeof TASK_LOCK, description: string) =>
    server.registerTool(
      spec.name,
      { description, inputSchema: toZod(spec) },
      async (args) => {
        try {
          const run = await runAction(deps, spec.name, args as Record<string, unknown>);
          if (!run.ok) return fail(run.error, run.extra);
          return ok({ success: true, change: describeChange(run.change), task: run.task });
        } catch (err) {
          return fail((err as Error).message);
        }
      },
    );
  privacyTool(TASK_LOCK, TASK_LOCK.description);
  privacyTool(TASK_UNLOCK, TASK_UNLOCK.description);
  privacyTool(TASK_SHARE, TASK_SHARE.description);
  privacyTool(TASK_UNSHARE, TASK_UNSHARE.description);

  // task_add_appreciation — add a user to the appreciation array.
  server.registerTool(
    'task_add_appreciation',
    {
      description:
        'Add a user to a task\'s appreciation list. Defaults to the configured actor when `user` is omitted. No-op if already present. Someone is either a doer or a thanker: a participant who appreciates leaves the participants, and the credit that goes with it.',
      inputSchema: {
        holon: z.string(),
        taskId: z.string(),
        user: userSchema.optional(),
      },
    },
    async (args) => {
      try {
        const user = await resolveParticipant(deps, args.holon, args.user ?? actorAsParticipant(deps.resolveActor()));
        return await changeCard(deps, args.holon, args.taskId, user, appreciateCard);
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // task_remove_appreciation — remove a user from the appreciation array.
  server.registerTool(
    'task_remove_appreciation',
    {
      description: 'Remove a user from a task\'s appreciation list by id.',
      inputSchema: {
        holon: z.string(),
        taskId: z.string(),
        userId: z.union([z.string(), z.number()]).optional()
          .describe('User id to remove. Defaults to the configured actor.'),
      },
    },
    async (args) => {
      try {
        const id = args.userId ?? deps.resolveActor().id;
        return await changeCard(deps, args.holon, args.taskId, { id }, unappreciateCard);
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // task_toggle_appreciation — toggle a user in the appreciation array.
  server.registerTool(
    'task_toggle_appreciation',
    {
      description:
        'Toggle a user\'s presence in a task\'s appreciation list. Defaults to the configured actor when `user` is omitted.',
      inputSchema: {
        holon: z.string(),
        taskId: z.string(),
        user: userSchema.optional(),
      },
    },
    async (args) => {
      try {
        const user = await resolveParticipant(deps, args.holon, args.user ?? actorAsParticipant(deps.resolveActor()));
        return await changeCard(deps, args.holon, args.taskId, user, toggleAppreciate);
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // task_complete — mark a task completed and run all canonical
  // side-effects through @holons/core: applyTaskCompletion (permission +
  // status guards), planTaskCompletion (derive REA actions + time-tracking
  // expenses from the equation), executeCompletionPlan (persist task,
  // events, and expenses). Bot/web/MCP all share this exact flow.
  server.registerTool(
    'task_complete',
    {
      description:
        'Mark a task/quest as completed. A RECURRING task is not closed: one occurrence is ticked off (the next open one unless `occurrence` names it) and the series stays open. Permission rule: completer must be initiator OR participant (or pass isAmbassador:true if the caller has verified it is an ambassador of the holon). Refuses if the task is already completed or stopped. Also records REA events (quest:initiated/completed, appreciation pairs, quest:time_logged) and time-tracking expenses derived from the holon\'s value equation.',
      inputSchema: toZod(TASK_COMPLETE, {
        isAmbassador: z
          .boolean()
          .optional()
          .describe('Set true to bypass initiator/participant check (caller has resolved ambassador rights elsewhere).'),
        occurrence: z
          .string()
          .optional()
          .describe('Recurring tasks only: the occurrence to tick off, by its start as task_get shows it (YYYY-MM-DD for an all-day series, an ISO instant for a timed one). Left out, the next occurrence still open is ticked off.'),
      }),
    },
    async (args) => {
      try {
        const completerId = args.completerId ?? deps.resolveActor().id;
        const hs = await deps.getHoloSphere();
        let taskId = args.taskId;
        if (!taskId && args.taskRef) {
          const all = ((await hs.getAll(args.holon, 'quests')) ?? []) as Array<Record<string, unknown>>;
          const found = fuzzyFindByTitle(args.taskRef, Array.isArray(all) ? all : Object.values(all));
          if (!found) return fail(`No task matches "${args.taskRef}".`, { holon: args.holon });
          if ('candidates' in found) {
            return fail('Several tasks match — pass taskId.', { candidates: found.candidates });
          }
          taskId = found.id;
        }
        if (!taskId) return fail('taskId or taskRef is required.');
        const existing = await hs.get(args.holon, 'quests', taskId);
        if (!existing) {
          return fail('Task not found.', { holon: args.holon, taskId });
        }
        // Who may is core's rule, asked for every id they go by here.
        const isAmbassador =
          args.isAmbassador === true || (await mayCompleteCard(hs, args.holon, existing as Quest, completerId));
        // A recurring task is never closed by doing it once: one occurrence
        // is ticked off and credited, the series stays open (the same rule
        // the kiosk and the dashboard follow).
        if (isRecurring(existing as Quest)) {
          const occurrence = args.occurrence?.trim() || nextOpenOccurrence(existing as Quest, new Date())?.when;
          if (!occurrence) return fail('This recurring task has no occurrence left to complete.', { holon: args.holon, taskId });
          const ticked = applyOccurrenceCompletion(existing as Quest, occurrence, completerId, { isAmbassador });
          if (!ticked.ok) {
            return fail(`Cannot complete this occurrence: ${ticked.reason}.`, { holon: args.holon, taskId, occurrence, reason: ticked.reason });
          }
          let eq = DEFAULT_EQUATION;
          try {
            eq = await loadEquation(hs, args.holon);
          } catch {
            // Falls back to DEFAULT_EQUATION when settings are unreadable.
          }
          const occPlan = planOccurrenceCompletion(ticked.task, occurrence, eq, { holonId: args.holon, now: Date.now() });
          const occOutcome = await executeCompletionPlan(hs, new REAEventStore(hs), args.holon, occPlan);
          if (!occOutcome.taskSaved) return fail('Save failed.', { holon: args.holon, taskId, errors: occOutcome.errors });
          return ok({
            success: true,
            recurring: true,
            occurrence,
            next: nextOpenOccurrence(ticked.task, new Date())?.when ?? null,
            task: ticked.task,
            savedActions: occOutcome.savedActions,
            savedExpenses: occOutcome.savedExpenses,
            errors: occOutcome.errors,
          });
        }
        const result = applyTaskCompletion(existing as Quest, completerId, { isAmbassador });
        if (!result.ok) {
          return fail(`Cannot complete task: ${result.reason}.`, {
            holon: args.holon,
            taskId,
            reason: result.reason,
          });
        }

        let equation = DEFAULT_EQUATION;
        try {
          equation = await loadEquation(hs, args.holon);
        } catch {
          // Falls back to DEFAULT_EQUATION when settings are unreadable.
        }

        const plan = planTaskCompletion(result.task, equation, {
          holonId: args.holon,
          now: Date.now(),
        });
        const eventStore = new REAEventStore(hs);
        const outcome = await executeCompletionPlan(hs, eventStore, args.holon, plan);

        if (!outcome.taskSaved) {
          return fail('Save failed.', {
            holon: args.holon,
            taskId,
            errors: outcome.errors,
          });
        }

        return ok({
          success: true,
          task: result.task,
          releasedHolograms: result.releasedHolograms,
          savedActions: outcome.savedActions,
          savedExpenses: outcome.savedExpenses,
          errors: outcome.errors,
        });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // task_delete — the Telegram card's cancel button / `/delete`. Core owns
  // who may (canDeleteTask) and how (deleteTaskWithCascade, which also
  // retracts the holograms published from it).
  server.registerTool(
    'task_delete',
    {
      description:
        "Permanently delete a task/event/card from the holon (its quests record) and retract the hologram copies published from it in other holons. Only the task's initiator, or a holon admin, may delete; anyone else is refused. Name the task by taskId, or by taskRef (its title as spoken). Acts as the calling member.",
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        taskId: z.string().optional().describe('Exact task id.'),
        taskRef: z.string().optional().describe('The task as the user named it (its title, roughly).'),
        isAdmin: z
          .boolean()
          .optional()
          .describe('Whether the caller is an admin of the holon (set by the server in chat groups).'),
      },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        const found = await findTask(hs, args.holon, args.taskId, args.taskRef);
        if ('error' in found) return fail(found.error, found.extra);
        const actor = deps.resolveActor();
        if (!canDeleteTask(found.task, actor.id, { isAdmin: args.isAdmin === true })) {
          return fail('Only the task\'s initiator or a holon admin can delete it.', {
            holon: args.holon,
            taskId: found.task.id,
          });
        }
        const result = await deleteTaskWithCascade(hs, args.holon, String(found.task.id));
        if (!result.sourceDeleted) return fail('Delete failed.', { holon: args.holon, taskId: found.task.id });
        return ok({ success: true, deleted: { id: found.task.id, title: found.task.title }, ...result });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // task_toggle_stop — the Telegram card's stop (veto) button.
  server.registerTool(
    'task_toggle_stop',
    {
      description:
        "Veto (stop) a task as the calling member, or withdraw their veto if they already stopped it. While any member's veto stands the task's status is 'stopped' and it cannot be completed; when the last veto is withdrawn it returns to 'ongoing'. A completed task keeps its status. Returns stopped:true if the veto was added, false if withdrawn.",
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        taskId: z.string().optional().describe('Exact task id.'),
        taskRef: z.string().optional().describe('The task as the user named it (its title, roughly).'),
      },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        const found = await findTask(hs, args.holon, args.taskId, args.taskRef);
        if ('error' in found) return fail(found.error, found.extra);
        const { task, stopped } = toggleStopper(found.task, actorAsParticipant(deps.resolveActor()));
        if (!(await saveTaskToHolon(hs, args.holon, task))) return fail('Save failed.', { holon: args.holon, taskId: task.id });
        return ok({ success: true, stopped, status: task.status, task });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // task_log_time — the Telegram card's ±15 min / ±1 h buttons.
  server.registerTool(
    'task_log_time',
    {
      description:
        "Log hours the calling member worked on a task (negative hours removes logged time). Adds to the task's timeTracking for that member and makes them a participant; removing more than they logged is refused; removing down to zero takes them off the participants unless they started or appreciated the task. Refused on a completed task. When the task is completed, logged hours become hour expenses credited to the member.",
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        taskId: z.string().optional().describe('Exact task id.'),
        taskRef: z.string().optional().describe('The task as the user named it (its title, roughly).'),
        hours: z.number().describe('Hours to add (e.g. 0.25, 1.5), or negative to remove.'),
      },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        const found = await findTask(hs, args.holon, args.taskId, args.taskRef);
        if ('error' in found) return fail(found.error, found.extra);
        const result = await logTimeOnCard(hs, args.holon, found.task, actorAsParticipant(deps.resolveActor()), args.hours);
        if (!result.ok) {
          const why =
            result.reason === 'completed'
              ? 'the task is already completed'
              : result.reason === 'insufficient'
                ? `only ${result.logged} h logged, cannot remove ${-args.hours} h`
                : 'hours must be a non-zero number';
          return fail(`Cannot log time: ${why}.`, { holon: args.holon, taskId: found.task.id, reason: result.reason });
        }
        if (!(await saveTaskToHolon(hs, args.holon, result.task))) {
          return fail('Save failed.', { holon: args.holon, taskId: found.task.id });
        }
        return ok({ success: true, loggedHours: result.logged, task: result.task });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );
}
