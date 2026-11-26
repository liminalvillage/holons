// SPDX-License-Identifier: AGPL-3.0-or-later
//
// View-model normalisation. The kiosk reads two lenses:
//   - `quests`  → the task backlog and the calendar. The lens is shared with
//     other domains (offers, needs, …), so core's `questKind` decides which
//     records reach which board — see `@holons/core/tasks/kind`.
//   - `library` → the library of things
// Core owns the meaning of these records; here we only shape them for display.

import { userName } from "@holons/core/identity";
import { nameFor } from "$lib/names";
import {
  isAgendaQuest,
  isQuestCompleted,
  isOverdue,
  isQuestSettled,
  isRecurring,
  questFrequency,
  questOccurrences,
  questSchedule,
  showsOnCalendar,
  taskWallPlacement,
  taskAssignees,
  taskPriority,
  unmetDependencies,
} from "@holons/core/tasks";
import type { Quest, QuestFrequency } from "@holons/core/tasks";
import type { IconName } from "./icons";
import {
  bookingStatus,
  dayKey,
  getDisplayBookings,
  isTimedBooking,
  ymd,
} from "@holons/core/library";
import type { LibraryItem } from "@holons/core/library";
import type { Role } from "@holons/core/roles";
import {
  getChecklistDisplayTitle,
  getChecklistIcon,
  isSpecialChecklist,
  migrateLegacyChecklistType,
} from "@holons/core/checklists";
import type { Checklist } from "@holons/core/checklists";
import { parseInstant } from "@holons/core/datetime";
import { importedCalendarColor, occurrenceSpan } from "@holons/core/calendar";
import type {
  ExternalCalendarEvent,
  ImportedCalendar,
} from "@holons/core/calendar";
import {
  recordKey,
  sourceHolonId,
  sourceRef,
  deleteRef,
} from "@holons/core/holosphere";
import type { Translator } from "./i18n";
import {
  holonColor,
  NOTE_COLORS,
  noteColor,
  type HolonColors,
} from "./palette";

// The post-it palette and the hash that picks from it live in lib/palette —
// the same algorithm colours a holon (board wash, dock orb, map hexagon), so
// it sits beside the holon overrides. Re-exported for the views. A card's
// fill is `noteColor(category)` — the same hash-into-the-palette step that
// colours a holon from its id (`holonColor`) and so the glow edge of every
// card mirrored from it (`sourceGlow` below): one algorithm, two seeds, and a
// colour that never shifts as records arrive or leave.
export { NOTE_COLORS, noteColor };

/**
 * Very slight, repeatable tilt (deg) for a note, keyed by id — stable, never
 * jittery, and deliberately never 0°: every post-it sits just barely askew.
 * Magnitude 0.5°…1.1°, sign from a hash bit.
 */
export function noteTilt(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++)
    hash = (hash << 5) - hash + seed.charCodeAt(i);
  const mag = 0.5 + (Math.abs(hash) % 7) / 10; // 0.5 … 1.1
  return (hash & 1 ? 1 : -1) * mag;
}

/**
 * Per-note entrance delay (s), keyed by id — so each card rises in at its OWN
 * time rather than the whole wall appearing at once. Hash-derived, so it's
 * stable per card and independent of list position. Spread across ~0…0.7s.
 */
export function noteRiseDelay(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++)
    hash = (hash << 5) - hash + seed.charCodeAt(i);
  return (Math.abs(hash) % 70) / 100; // 0.00 … 0.69s
}

/**
 * Starting rotation (deg) for a note's entrance — it spins from this angle and
 * settles into its resting tilt as it lands. Hash-derived per card so each
 * rotates in its own direction/amount. Magnitude 6°…10°, sign from a hash bit.
 */
export function noteRiseRot(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++)
    hash = (hash << 5) - hash + seed.charCodeAt(i);
  const mag = 6 + (Math.abs(hash) % 5); // 6 … 10
  return (hash & 2 ? 1 : -1) * mag;
}

// Settled = completed/cancelled/deleted — core owns the rule (it also drives
// which dependencies still block, so the two must never drift apart).
const isDone = isQuestSettled;

/**
 * Parse a quest's `when`/`ends` into a local Date for display. The store is
 * always UTC, so a timezone-qualified ISO instant is shown in the viewer's
 * local time; bare wall-clock strings are legacy data read as local. The
 * canonical parser lives in `@holons/core/datetime` — this re-export keeps the
 * kiosk's existing call sites stable.
 */
export const parseWhen = parseInstant;

type Names = Record<string, string>;

// Provenance of federated/hologram records (which holon a foreign record
// actually lives in, and where a write on it must land). The rule moved to
// `@holons/core/holosphere` so every surface shares it; these re-exports keep
// the kiosk's existing call sites stable.
export { sourceHolonId, sourceRef, deleteRef, recordKey };

/**
 * Resolve a foreign item's source holon to a friendly label — the partner's
 * name when known (from the federation snapshot, or stamped on the provenance
 * envelope), else its id — or `undefined` for the kiosk's own items.
 * Exported for surfaces that work on RAW records (e.g. the detail modal).
 */
export function sourceLabel(rec: unknown, names?: Names): string | undefined {
  const id = sourceHolonId(rec);
  if (!id) return undefined;
  const r = rec as {
    _hologram?: { sourceHolonName?: string };
    _federation?: { originName?: string };
  };
  return (
    names?.[id] ??
    r._hologram?.sourceHolonName ??
    r._federation?.originName ??
    nameFor(id)
  );
}

/**
 * The glow-edge colour for a foreign item (one mirrored from another holon via
 * federation or a hologram): its origin holon's colour — the SAME colour that
 * holon's board is washed with and its dock orb and map hexagon are painted in
 * (`holonColor` in lib/palette: the card hash of the id unless the holon's
 * settings choose one; `colors` carries the overrides learned so far).
 * `undefined` for the kiosk's own items — they get no glow. Returned ready to
 * drop into a `--glow` custom property.
 */
export function sourceGlow(
  rec: unknown,
  colors?: HolonColors,
): string | undefined {
  const id = sourceHolonId(rec);
  if (!id) return undefined;
  return holonColor(id, colors);
}

/**
 * True for a hologram — a card mirrored here BY REFERENCE from its source
 * holon (the `_hologram` envelope), as opposed to a federation-aggregated
 * copy. Holograms render as literal projections of the original post-it
 * (see `.holo` in app.css).
 */
/**
 * Per-card animation seed in [0, 1), hashed from the card's id — the flicker
 * and sweep clocks of every hologram derive from it (see `.holo` in app.css),
 * so no two projections glitch in unison, including elements that carry no
 * `--tilt` of their own (list rows, the detail modal).
 */
export function holoSeed(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++)
    hash = (hash << 5) - hash + seed.charCodeAt(i);
  return (Math.abs(hash) % 997) / 997;
}

export function isHologram(rec: unknown): boolean {
  // Same condition core's provenance rule uses (`sourceHolonId`), so the
  // projection look and the source glow always agree on what's a hologram.
  const r = rec as { _hologram?: { isHologram?: boolean } } | null | undefined;
  return !!r?._hologram?.isHologram;
}

export interface CalendarEvent {
  id: string;
  title: string;
  date: Date;
  /**
   * End of the span (from the quest's `ends`/`until`), when set. For an
   * all-day range this is the LAST day at midnight — inclusive, not a
   * boundary. See `questSchedule` in @holons/core/tasks.
   */
  end?: Date;
  /** Calendar days covered, inclusive: 1 for an ordinary same-day card. */
  days: number;
  /** `days > 1` — a range that reads as an event and shows on each day. */
  multiDay: boolean;
  category?: string;
  location?: string;
  allDay: boolean;
  /** Participants, for the avatar stack. */
  people: TaskPerson[];
  /** Number of appreciators. */
  appreciation: number;
  /** Federation partner this came from, when aggregating; own items omit it. */
  source?: string;
  /** The source holon's id — what a tap on the source badge travels to. */
  sourceId?: string;
  /** Glow-edge colour for a federated/hologram item, keyed by its source holon. */
  sourceColor?: string;
  /** True for a hologram — a by-reference mirror of the source holon's card. */
  hologram?: boolean;
  /**
   * Set only on a library booking span (see {@link toBookingEvents}): the
   * library item the span belongs to, so a tap opens the item's card rather
   * than looking for a quest that doesn't exist.
   */
  libraryItemId?: string;
  /**
   * Set only on an entry read out of a subscribed external calendar (see
   * `$lib/calendars`). There is no quest behind it, so the board must not
   * drag, resize or open it — it is something the holon watches, not owns.
   */
  external?: { calendarName: string; url: string };
  /**
   * The note colour to draw this event in, when it isn't the category's: an
   * external calendar's colour (see {@link externalEventColor}), so every
   * entry of one feed reads as one colour on the board.
   */
  color?: string;
  /**
   * Done: a completed quest, or a ticked-off occurrence of a series. It stays
   * on the calendar as a record, drawn struck through.
   */
  completed?: boolean;
  /**
   * Set on one occurrence of a recurring series (see `questOccurrences` in
   * @holons/core/tasks). `id` is then unique to the occurrence; the quest a
   * tap opens and a gesture writes is `seriesId`, and `when` is this
   * occurrence's stored start — what ticking it off records. The series'
   * own record is never drawn as a card of its own.
   */
  occurrence?: {
    seriesId: string;
    when: string;
    completed: boolean;
    frequency: QuestFrequency;
  };
}

export interface TaskPerson {
  id: string | number;
  name: string;
}

export interface BacklogTask {
  id: string;
  title: string;
  category?: string;
  /** Full description, shown on the swipe deck's big card (the wall omits it). */
  description?: string;
  /** Optional image (URL or Telegram file_id) shown on the card. */
  picture?: string | null;
  due?: Date | null;
  participants: number;
  /** The participants themselves, for the avatar stack. */
  people: TaskPerson[];
  /** Number of appreciators. */
  appreciation: number;
  /** Ids of the appreciators, so a card can show whether *you* appreciate it. */
  appreciatedBy: (string | number)[];
  source?: string;
  /** The source holon's id — what a tap on the source badge travels to. */
  sourceId?: string;
  /** Glow-edge colour for a federated/hologram item, keyed by its source holon. */
  sourceColor?: string;
  /** True for a hologram — a by-reference mirror of the source holon's card. */
  hologram?: boolean;
  /** Who proposed the quest (the "idea" behind it), for the lightbulb chip. */
  initiator?: TaskPerson | null;
  /** Manual sort position set by drag-to-reorder; absent ⇒ unordered. */
  orderIndex?: number;
  /** Creation instant (epoch ms; 0 unknown), for the newest-first default. */
  created: number;
  /**
   * The cadence of a recurring task, or null for a one-off. When set, `due`
   * is the NEXT occurrence still to do, not the day the series began.
   */
  frequency: QuestFrequency | null;
  /**
   * How many of this task's dependencies are still open. 0 ⇒ a current leaf
   * of the graph (self-standing, or every predecessor completed): actionable
   * now. Blocked tasks sort after the leaves and stay out of the swipe deck.
   */
  unmetDeps: number;
  /** Work management (core/tasks work.ts); 'none' when unset. */
  priority?: "none" | "low" | "medium" | "high" | "urgent";
  /** Stored due date (bare date or ISO instant), if any. */
  dueDate?: string;
  /** Member ids the task is assigned to. */
  assignees?: string[];
  /** True when the due date has passed and the task is still open. */
  overdue?: boolean;
  /**
   * The quest's stored `dependencies` list, verbatim (its predecessors' ids).
   * The graph view draws these as edges; ones that lead nowhere — a settled
   * quest, an id not on the board — are simply not rendered (`layoutDag`
   * drops dangling endpoints). `unmetDeps` counts the still-open subset.
   */
  dependencies: string[];
  /** Completed — shown (faded) only while the Tasks views' Done switch is on. */
  completed?: boolean;
}

/**
 * Friendly display name for a person record: the first name and a dotted
 * surname ("Roberto V."), the way people are named on every kiosk surface.
 * Tolerates both the Telegram snake_case participants (`first_name`) and the
 * quest initiator's camelCase (`firstName`). A record with no name at all
 * falls back to its bare username, then its id — never a handle when a name
 * exists.
 */
export function personName(p: any): string {
  // Core's one rule ("Roberto V."); an unnamed record is named by the
  // resolver (its users record elsewhere, the key directory, its kind 0),
  // else shown in the short form — never a bare id.
  const own = userName(p, {
    lastName: "initial",
    idFallback: false,
    unknown: "",
  });
  if (own) return own;
  return p?.id != null ? nameFor(p.id) : "";
}

/** The quest's initiator as an avatar-stack person, or null when unset. */
function toInitiator(q: Quest): TaskPerson | null {
  const i = q.initiator;
  if (!i || i.id == null) return null;
  return { id: i.id, name: personName(i) };
}

/** Map a quest's participant/appreciation array to avatar-stack people. */
export function toPeople(arr: unknown): TaskPerson[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((p: any) => ({ id: p?.id ?? p?.username, name: personName(p) }))
    .filter((p: TaskPerson) => p.id != null);
}

function countOf(arr: unknown): number {
  return Array.isArray(arr) ? arr.length : 0;
}

/** Appreciator ids, for matching against the logged-in user. */
function idsOf(arr: unknown): (string | number)[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((p: any) => p?.id ?? p?.username)
    .filter((id): id is string | number => id != null);
}

/**
 * Human label for a due date relative to `now`: "today" / "tomorrow" /
 * "yesterday", day counts inside a week, else a short date. Compares calendar
 * days, not 24h spans, so 23:59 → 00:01 still reads "tomorrow". Callers pass
 * the reactive `$t`/`$locale` so the label re-renders on a language switch.
 */
export function dueLabelFor(
  due: Date | null | undefined,
  now: Date,
  t: Translator,
  locale: string,
): string | null {
  if (!due) return null;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const day = new Date(due);
  day.setHours(0, 0, 0, 0);
  const days = Math.round((day.getTime() - today.getTime()) / 86_400_000);
  if (days === 0) return t("dates.today");
  if (days === 1) return t("dates.tomorrow");
  if (days === -1) return t("dates.yesterday");
  if (days < 0) return t("dates.daysAgo", { n: -days });
  if (days < 7) return t("dates.inDays", { n: days });
  return due.toLocaleDateString(locale, { day: "numeric", month: "short" });
}

/**
 * The span recurring series are drawn across: a season back, so a ticked-off
 * occurrence stays visible for a while, and a year and a half ahead — as far
 * as anyone pages the year view. The web dashboard uses the same reach.
 */
export function occurrenceWindow(now: Date): { start: Date; end: Date } {
  const start = new Date(now);
  start.setMonth(start.getMonth() - 3);
  const end = new Date(now);
  end.setMonth(end.getMonth() + 18);
  return { start, end };
}

/**
 * Dated quests → calendar events, soonest first. The calendar is also a
 * record: a past event stays, and a completed one is drawn as done (core's
 * `showsOnCalendar` — only cancelled and deleted quests leave). A recurring
 * series contributes one event per occurrence inside {@link occurrenceWindow}
 * around `now` (core expands the cadence), each tagged with `occurrence` so a
 * tap or a drag reaches the series behind it.
 */
export function toEvents(
  quests: Quest[],
  names?: Names,
  t?: Translator,
  colors?: HolonColors,
  now: Date = new Date(),
): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const seen = new Set<string>();
  const window = occurrenceWindow(now);
  for (const q of quests) {
    // Dated tasks and events only, completed ones included. Offers, needs and
    // whatever else a domain parks on the `quests` lens have their own boards
    // — core draws that line (`showsOnCalendar`), so an offer's expiry never
    // lands on the calendar.
    if (!showsOnCalendar(q)) continue;
    const completed = isQuestCompleted(q);
    const id = String(q.id ?? q.title);
    // Federation shares quests, so the same id can arrive from several holons —
    // keep the first (the kiosk's own copy) so view keys stay unique.
    if (seen.has(id)) continue;
    seen.add(id);
    const common = {
      title: q.title || (t ? t("common.untitled") : "Untitled"),
      category: q.category,
      location: q.location,
      people: toPeople(q.participants),
      appreciation: countOf(q.appreciation),
      source: sourceLabel(q, names),
      sourceId: sourceHolonId(q),
      sourceColor: sourceGlow(q, colors),
      hologram: isHologram(q),
    };
    const frequency = questFrequency(q);
    // A series whose every occurrence lies beyond the window (it starts more
    // than a season ahead) falls through and draws as its own start instead.
    const occurrences =
      frequency && isRecurring(q)
        ? questOccurrences(
            q,
            // A completed series has run its course: what happened stays on
            // the board, nothing more is drawn ahead of today.
            completed ? { start: window.start, end: now } : window,
          )
        : [];
    if (frequency && occurrences.length) {
      for (const occ of occurrences) {
        const {
          start: date,
          end,
          allDay,
          days,
          multiDay,
        } = questSchedule(occ.schedule);
        if (!date) continue;
        out.push({
          ...common,
          // `::` matches the dashboard's instance keys; nothing parses it —
          // the series id rides along explicitly.
          id: `${id}::${occ.when}`,
          date,
          end: end ?? undefined,
          days,
          multiDay,
          allDay,
          completed: completed || occ.completed,
          occurrence: {
            seriesId: id,
            when: occ.when,
            completed: completed || occ.completed,
            frequency,
          },
        });
      }
      continue;
    }
    const { start: date, end, allDay, days, multiDay } = questSchedule(q);
    if (!date) continue;
    out.push({
      ...common,
      id,
      date,
      end: end ?? undefined,
      days,
      multiDay,
      allDay,
      completed,
    });
  }
  return out.sort((a, b) => a.date.getTime() - b.date.getTime());
}

/**
 * How the backlog ranks within each blocked/unblocked group (the Sort pill):
 * most-appreciated first (`loved`, the default — recency breaks ties),
 * newest first (`new`), or the hand-dragged `orderIndex` (`manual`).
 */
export type TaskSort = "loved" | "new" | "manual";

/**
 * What is still ahead → the backlog wall. The `quests` lens is shared, so
 * core's `taskWallPlacement` decides: open tasks, plus events that are still
 * to come — never a past one, and a recurring series as ONE card, its next
 * open occurrence. Marketplace offers/requests/needs and any other domain's
 * records stay off the wall.
 */
export function toBacklog(
  quests: Quest[],
  names?: Names,
  sort: TaskSort = "loved",
  t?: Translator,
  colors?: HolonColors,
  now: Date = new Date(),
): BacklogTask[] {
  const out: BacklogTask[] = [];
  const seen = new Set<string>();
  // Computed over the FULL quest list (including settled quests) so a
  // dependency on a completed quest no longer blocks its successor.
  const unmet = unmetDependencies(quests);
  for (const q of quests) {
    if (isDone(q)) continue;
    // A hard `put(null)` delete (vs the `_deleted` tombstone) leaves a husk node
    // that older writers emitted with every field nulled; the live subscription forwards
    // it (it only swallows a clean null). Skip these — otherwise the board shows
    // a phantom "Untitled" card that flips with the real one and re-triggers the
    // FLIP reshuffle endlessly.
    if (q.id == null && !q.title) continue;
    // Tasks and upcoming events. A past event belongs to the calendar alone,
    // offers/needs to their own board, and an unknown type to whichever
    // domain wrote it — core's `taskWallPlacement` is the single rule (see
    // `@holons/core/tasks/placement`), so nothing new leaks onto the wall.
    const placement = taskWallPlacement(q, now);
    if (!placement) continue;
    const id = String(q.id ?? q.title);
    if (seen.has(id)) continue; // dedupe federated copies of the same quest
    seen.add(id);
    out.push(
      toBacklogTask(
        q,
        placement.due,
        unmet.get(id)?.length ?? 0,
        names,
        t,
        colors,
      ),
    );
  }
  // Current leaves first — a task blocked by open dependencies can't be acted
  // on yet, so it never outranks actionable work regardless of the chosen
  // sort. Within each group the Sort pill's ranking applies, with the title
  // as a stable final tiebreak.
  return out.sort((a, b) => {
    const ablocked = a.unmetDeps > 0;
    const bblocked = b.unmetDeps > 0;
    if (ablocked !== bblocked) return ablocked ? 1 : -1;
    if (sort === "manual") {
      const ai = a.orderIndex;
      const bi = b.orderIndex;
      if (ai != null && bi != null) {
        if (ai !== bi) return ai - bi;
      } else if (ai != null) {
        return -1;
      } else if (bi != null) {
        return 1;
      }
    } else {
      if (sort === "loved" && a.appreciation !== b.appreciation)
        return b.appreciation - a.appreciation;
      if (a.created !== b.created) return b.created - a.created;
    }
    return a.title.localeCompare(b.title);
  });
}

/** One quest as a backlog card — shared by the open backlog and the completed list. */
function toBacklogTask(
  q: Quest,
  due: Date | null,
  unmetDeps: number,
  names?: Names,
  t?: Translator,
  colors?: HolonColors,
): BacklogTask {
  const id = String(q.id ?? q.title);
  // A recurring card is due when its next open occurrence is, not on the
  // day the series began (core walks the cadence past the ticked-off ones).
  const frequency = isRecurring(q) ? questFrequency(q) : null;
  return {
    id,
    title: q.title || (t ? t("common.untitled") : "Untitled"),
    category: q.category,
    description: q.description || undefined,
    picture: q.picture ?? null,
    due,
    frequency,
    participants: countOf(q.participants),
    people: toPeople(q.participants),
    appreciation: countOf(q.appreciation),
    appreciatedBy: idsOf(q.appreciation),
    source: sourceLabel(q, names),
    sourceId: sourceHolonId(q),
    sourceColor: sourceGlow(q, colors),
    hologram: isHologram(q),
    initiator: toInitiator(q),
    // Tolerate a string round-trip from the store (e.g. "3") so manual order
    // survives a reload.
    orderIndex:
      q.orderIndex != null && Number.isFinite(Number(q.orderIndex))
        ? Number(q.orderIndex)
        : undefined,
    created: (() => {
      const t = Date.parse(String(q.created ?? ""));
      return Number.isFinite(t) ? t : 0;
    })(),
    unmetDeps,
    priority: taskPriority(q),
    dueDate: q.dueDate || undefined,
    assignees: taskAssignees(q),
    overdue: isOverdue(q),
    dependencies: ((q.dependencies as string[] | undefined) ?? []).map(String),
  };
}

/**
 * The completed tasks, for the Tasks views' Done switch: every completed task
 * or event, newest first, each marked `completed` so the views draw it faded
 * after the open ones. Cancelled/deleted quests are settled but not done, so
 * they never show; a recurring series shows here once the series itself is
 * completed (its ticked-off occurrences stay on the series' open card).
 */
export function toCompletedTasks(
  quests: Quest[],
  names?: Names,
  t?: Translator,
  colors?: HolonColors,
): BacklogTask[] {
  const out: BacklogTask[] = [];
  const seen = new Set<string>();
  for (const q of quests) {
    if (q.id == null && !q.title) continue; // a hard-delete husk, see toBacklog
    if (!isQuestCompleted(q) || !isAgendaQuest(q)) continue;
    const id = String(q.id ?? q.title);
    if (seen.has(id)) continue; // dedupe federated copies of the same quest
    seen.add(id);
    out.push({
      // No due date: on a done card it would only read as overdue.
      ...toBacklogTask(q, null, 0, names, t, colors),
      completed: true,
    });
  }
  return out.sort(
    (a, b) => b.created - a.created || a.title.localeCompare(b.title),
  );
}

export interface LibraryThing {
  id: string;
  title: string;
  type: string;
  /**
   * Optional photo of the thing, same encoding as a quest's (URL, data-URI or
   * Telegram file_id — see `$lib/image`). Not part of core's `LibraryItem`
   * interface: no writer sets one today, but bot-created and federated items
   * can carry it, so it's read through the record's open index signature.
   */
  picture?: string | null;
  available: boolean;
  /** Out past its time: the booking ended and the thing was never returned. */
  overdue?: boolean;
  borrower?: string | null;
  /** Who has it out (Telegram id), for the "my things" filter. */
  borrowerId?: number | string | null;
  /** When the current borrow is due back, when known. */
  returnBy?: Date | null;
  source?: string;
  /** The source holon's id — what a tap on the source badge travels to. */
  sourceId?: string;
  /** Glow-edge colour for a federated/hologram item, keyed by its source holon. */
  sourceColor?: string;
  /** True for a hologram — a by-reference mirror of the source holon's card. */
  hologram?: boolean;
}

export interface RoleCard {
  id: string;
  title: string;
  description?: string;
  /** Members holding the role, for the avatar stack. */
  people: TaskPerson[];
  /** Number of members. */
  count: number;
  source?: string;
  /** The source holon's id — what a tap on the source badge travels to. */
  sourceId?: string;
  /** Glow-edge colour for a federated/hologram item, keyed by its source holon. */
  sourceColor?: string;
  /** True for a hologram — a by-reference mirror of the source holon's card. */
  hologram?: boolean;
}

/** Roles lens → display cards, alphabetical by title. */
export function toRoles(
  roles: Role[],
  names?: Names,
  t?: Translator,
  colors?: HolonColors,
): RoleCard[] {
  const seen = new Set<string>();
  return roles
    .map((r) => ({
      id: String(r.id ?? r.title ?? ""),
      title: r.title || (t ? t("roles.untitledRole") : "Untitled role"),
      description: r.description || undefined,
      people: toPeople(r.participants),
      count: countOf(r.participants),
      source: sourceLabel(r, names),
      sourceId: sourceHolonId(r),
      sourceColor: sourceGlow(r, colors),
      hologram: isHologram(r),
    }))
    .filter((r) => {
      // Drop blanks and federated duplicates so view keys stay unique.
      if (!r.id || seen.has(r.id)) return false;
      seen.add(r.id);
      return true;
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

export interface ChecklistCard {
  /**
   * The record's own id — its name in the store, and what a write targets.
   * NOT unique across holons: every holon has an `agenda` and a `shopping`.
   * Use {@link ChecklistCard.key} to identify a card in the view.
   */
  id: string;
  /**
   * View identity: unique even when partners contribute a list of the same
   * name (`recordKey` — `origin::id` for a foreign list, the bare id for our
   * own). Svelte keys, open-panel state and lookups all run off this.
   */
  key: string;
  title: string;
  /** The list kind's icon: the calendar for the agenda, the cart for
   *  shopping, a ticked list for everything else. */
  icon: IconName;
  /** Items done / total, for the progress chip. */
  done: number;
  total: number;
  /** Agenda/shopping — undeletable, pinned ahead of the ad-hoc lists. */
  special: boolean;
  /** Who created the list (raw id). */
  creator?: string | number | null;
  source?: string;
  /** The source holon's id — what a tap on the source badge travels to. */
  sourceId?: string;
  /** Glow-edge colour for a federated/hologram item, keyed by its source holon. */
  sourceColor?: string;
  /** True for a hologram — a by-reference mirror of the source holon's card. */
  hologram?: boolean;
}

/**
 * Checklists lens → display cards: the special agenda/shopping lists first,
 * then alphabetical. Legacy records are run through core's type migration so
 * the icon/special rules see a typed list.
 */
/** The list kind's icon — core's emoji for the kind, mapped to the catalog. */
function checklistIcon(list: Checklist): IconName {
  switch (getChecklistIcon(list)) {
    case "📅":
      return "calendar";
    case "🛒":
      return "cart";
    default:
      return "check-square";
  }
}

export function toChecklists(
  lists: Checklist[],
  names?: Names,
  colors?: HolonColors,
): ChecklistCard[] {
  const seen = new Set<string>();
  return lists
    .filter((c) => c && c.id != null && String(c.id).length > 0)
    .map((c) => {
      const typed = migrateLegacyChecklistType({ ...c });
      const items = Array.isArray(typed.items) ? typed.items : [];
      return {
        id: String(typed.id),
        key: recordKey(c, String(typed.id)),
        title: getChecklistDisplayTitle(typed),
        icon: checklistIcon(typed),
        done: items.filter((i) => i?.checked).length,
        total: items.length,
        special: isSpecialChecklist(typed),
        creator: typed.creator ?? null,
        source: sourceLabel(c, names),
        sourceId: sourceHolonId(c),
        sourceColor: sourceGlow(c, colors),
        hologram: isHologram(c),
      };
    })
    .filter((c) => {
      // Dedupe on the ORIGIN-qualified key, not the bare id: a partner's
      // `shopping` is a different list from ours and both belong on the board.
      if (seen.has(c.key)) return false;
      seen.add(c.key);
      return true;
    })
    .sort((a, b) => {
      if (a.special !== b.special) return a.special ? -1 : 1;
      if (a.title !== b.title) return a.title.localeCompare(b.title);
      // Same-named lists from different holons: our own first (its key is the
      // bare id), then partners by origin.
      const aOwn = a.key === a.id;
      const bOwn = b.key === b.id;
      if (aOwn !== bOwn) return aOwn ? -1 : 1;
      return a.key.localeCompare(b.key);
    });
}

/** Library lens → display things, available first then alphabetical. */
export function toThings(
  items: LibraryItem[],
  names?: Names,
  t?: Translator,
  colors?: HolonColors,
  now: Date = new Date(),
): LibraryThing[] {
  const seen = new Set<string>();
  return items
    .map((it) => {
      // Core reads the state from the bookings at `now` — the stored
      // `borrowed` flag is only as fresh as the item's last write.
      const { state, booking } = bookingStatus(it, now);
      return {
        id: String(it.id ?? ""),
        title: String(it.id ?? (t ? t("common.untitled") : "Untitled")),
        type: String(it.type ?? "other"),
        picture: (it.picture as string | undefined) ?? null,
        available: state === "available",
        overdue: state === "overdue",
        borrower: booking?.borrower ?? null,
        borrowerId: booking?.borrowerId ?? null,
        returnBy: booking ? bookingEdge(booking.end) : null,
        source: sourceLabel(it, names),
        sourceId: sourceHolonId(it),
        sourceColor: sourceGlow(it, colors),
        hologram: isHologram(it),
      };
    })
    .filter((t) => {
      // Drop blanks and federated duplicates so view keys stay unique.
      if (!t.id || seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    })
    .sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.title.localeCompare(b.title);
    });
}

/** Local midnight of a `YYYY-MM-DD` day, or `null` when it doesn't parse. */
function dayStart(day: string): Date | null {
  const d = new Date(`${dayKey(day)}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A booking bound as a local Date: its clock time when timed, else midnight. */
function bookingEdge(bound: string): Date | null {
  const d = new Date(bound.length === 16 ? bound : `${dayKey(bound)}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Occurrences read out of a calendar the holon FOLLOWS → board events.
 *
 * There is no quest behind these, so they carry `external` and the board
 * refuses to drag, resize or open them (see CalendarView). Core owns the
 * iCal semantics — including that an all-day DTEND is exclusive, which
 * `occurrenceSpan` turns into the inclusive span a board draws.
 */
export function toExternalEvents(
  occurrences: ExternalCalendarEvent[],
  calendar: ImportedCalendar,
): CalendarEvent[] {
  const color = externalEventColor(calendar);
  return occurrences.map((ev) => {
    const { end, days, multiDay } = occurrenceSpan(ev);
    return {
      // Namespaced by feed: two calendars can carry the same UID (an
      // invitation that reached both), and view keys must stay unique.
      id: `ext:${calendar.id}:${ev.id}`,
      title: ev.title,
      date: ev.start,
      end,
      days,
      multiDay,
      location: ev.location,
      allDay: ev.allDay,
      people: [],
      appreciation: 0,
      external: { calendarName: calendar.name, url: calendar.url },
      color,
    };
  });
}

/**
 * The colour a followed calendar's events are drawn in: the colour a
 * caretaker chose for the feed, else the post-it note its id hashes to (core
 * owns the rule — `importedCalendarColor` — this supplies the kiosk palette).
 */
export function externalEventColor(
  calendar: Pick<ImportedCalendar, "id" | "color">,
): string {
  return importedCalendarColor(calendar, NOTE_COLORS);
}

/**
 * Library bookings → all-day calendar spans, one per booking: the data behind
 * the Library's calendar layout, which answers "when is this gone?" at a
 * glance. The web dashboard overlays the very same spans on its main calendar
 * (`$lib/util/libraryBookings.buildBookingSpans`); the kiosk feeds them to its
 * own CalendarView instead, so both surfaces read one booking model.
 *
 * Core owns what a booking IS — `getDisplayBookings` also synthesizes one for
 * items that still carry only the legacy single-borrow fields, so old data
 * shows up too. The shaping here is purely for display:
 *
 * - `category` is the item's name, so the note-colour hash gives every item a
 *   stable colour of its own (the same trick web's `getItemColor` plays).
 * - the borrower rides in `people`, so the avatar stack and the Mine scope
 *   ("the bookings that are mine") work without a special case.
 */
export function toBookingEvents(
  items: LibraryItem[],
  names?: Names,
  colors?: HolonColors,
): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const itemId = String(item.id ?? "");
    // Federation shares the library, so the same item can arrive from several
    // holons — keep the first (our own copy) so view keys stay unique.
    if (!itemId || item._deleted || seen.has(itemId)) continue;
    seen.add(itemId);
    const source = sourceLabel(item, names);
    const sourceId = sourceHolonId(item);
    const sourceColor = sourceGlow(item, colors);
    const hologram = isHologram(item);
    for (const b of getDisplayBookings(item)) {
      // A booking by the clock sits on the day grid at its own hours; one for
      // whole days is an all-day span.
      const timed = isTimedBooking(b);
      const date = timed ? bookingEdge(b.start) : dayStart(b.start);
      const end = timed ? bookingEdge(b.end) : dayStart(b.end);
      if (!date || !end) continue;
      // Days touched. A timed end is exclusive (until midnight does not reach
      // into the next day), so the last day is the one of its final minute.
      const first = dayStart(b.start);
      const last = timed
        ? dayStart(ymd(new Date(end.getTime() - 60_000)))
        : end;
      if (!first || !last) continue;
      // Inclusive day count; rounded because a DST boundary inside the range
      // makes the millisecond span 23h or 25h, not a whole number of days.
      const days = Math.max(
        1,
        Math.round((last.getTime() - first.getTime()) / 86_400_000) + 1,
      );
      const who = b.borrower || (b.borrowerId ? nameFor(b.borrowerId) : "");
      out.push({
        id: `booking-${itemId}-${b.id}`,
        libraryItemId: itemId,
        title: itemId,
        date,
        end,
        days,
        multiDay: days > 1,
        category: itemId,
        allDay: !timed,
        people: who ? [{ id: b.borrowerId || who, name: who }] : [],
        appreciation: 0,
        source,
        sourceId,
        sourceColor,
        hologram,
      });
    }
  }
  return out.sort((a, b) => a.date.getTime() - b.date.getTime());
}

/**
 * Tap-to-filter suggestions for the search dropdown: every distinct category,
 * every person and every holon currently visible on the board. People are
 * gathered from event/task participants, task initiators, role holders, and
 * library borrowers, deduped case-insensitively (first spelling wins) so
 * "Anna" from a task and "anna" from a role collapse into one chip. Holons are
 * the cards' sources: `HERE` for this holon's own, else the source holon's id.
 */
export interface SearchSuggestions {
  categories: string[];
  people: string[];
  holons: { id: string; name: string }[];
}

/** The holon facet's key for this holon's own cards (they carry no source). */
export const HERE = "";

export function toSuggestions(
  events: CalendarEvent[],
  backlog: BacklogTask[],
  roles: RoleCard[],
  things: LibraryThing[],
): SearchSuggestions {
  const categories = [
    ...new Set(
      [...events, ...backlog]
        .map((c) => c.category)
        .filter((c): c is string => !!c && c.length > 0),
    ),
  ].sort((a, b) => a.localeCompare(b));

  const people = new Map<string, string>();
  const addPerson = (name: string | null | undefined) => {
    const n = name?.trim();
    if (n && !people.has(n.toLowerCase())) people.set(n.toLowerCase(), n);
  };
  for (const e of events) e.people.forEach((p) => addPerson(p.name));
  for (const t of backlog) {
    t.people.forEach((p) => addPerson(p.name));
    addPerson(t.initiator?.name);
  }
  for (const r of roles) r.people.forEach((p) => addPerson(p.name));
  for (const t of things) addPerson(t.borrower);

  // This holon first, then the sources by name.
  const holons = new Map<string, string>();
  for (const c of [...events, ...backlog, ...roles, ...things]) {
    const id = c.sourceId ?? HERE;
    if (!holons.has(id)) holons.set(id, id === HERE ? "" : (c.source ?? id));
  }
  const foreign = [...holons]
    .filter(([id]) => id !== HERE)
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    categories,
    people: [...people.values()].sort((a, b) => a.localeCompare(b)),
    holons: holons.has(HERE) ? [{ id: HERE, name: "" }, ...foreign] : foreign,
  };
}

/**
 * What the header search bar narrows by: free text, plus the facet chips
 * toggled on in its dropdown. Within a facet any chip matches (Anna OR
 * Bruno); across facets and text every part must (Anna AND garden).
 */
export interface SearchFilter {
  text: string;
  people: string[];
  categories: string[];
  holons: string[];
}

/** Whether the filter narrows anything at all. */
export function isFiltering(f: SearchFilter | string): boolean {
  if (typeof f === "string") return f.trim() !== "";
  return (
    f.text.trim() !== "" ||
    f.people.length > 0 ||
    f.categories.length > 0 ||
    f.holons.length > 0
  );
}

/** Fields the kiosk search bar matches against, across every view model. */
interface Searchable {
  title?: string;
  category?: string;
  location?: string;
  description?: string;
  type?: string;
  source?: string;
  sourceId?: string;
  borrower?: string | null;
  people?: TaskPerson[];
  initiator?: TaskPerson | null;
}

/**
 * Filter view-model items by the search bar: case-insensitive text where an
 * item must match *every* whitespace-separated term (AND), and each facet
 * with chips on must hold one of them (see `SearchFilter`). A plain string is
 * text only. An empty filter passes the list straight through (same
 * reference — no needless re-render).
 */
export function filterBySearch<T extends Searchable>(
  items: T[],
  filter: SearchFilter | string,
): T[] {
  if (!isFiltering(filter)) return items;
  const f: SearchFilter =
    typeof filter === "string"
      ? { text: filter, people: [], categories: [], holons: [] }
      : filter;
  const q = f.text.trim().toLowerCase();
  const terms = q ? q.split(/\s+/) : [];
  const people = new Set(f.people.map((p) => p.toLowerCase()));
  const categories = new Set(f.categories.map((c) => c.toLowerCase()));
  const holons = new Set(f.holons);
  return items.filter((it) => {
    if (holons.size && !holons.has(it.sourceId ?? HERE)) return false;
    if (
      categories.size &&
      !(it.category && categories.has(it.category.toLowerCase()))
    )
      return false;
    if (people.size) {
      const who = [
        ...(it.people?.map((p) => p.name) ?? []),
        it.initiator?.name,
        it.borrower,
      ];
      if (!who.some((n) => n && people.has(n.trim().toLowerCase())))
        return false;
    }
    if (!terms.length) return true;
    const hay = [
      it.title,
      it.category,
      it.location,
      it.description,
      it.type,
      it.source,
      it.borrower ?? undefined,
      ...(it.people?.map((p) => p.name) ?? []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/** i18n key per task priority (keys are typed, so no string concatenation). */
export const PRIORITY_KEYS = {
  none: "priority.none",
  low: "priority.low",
  medium: "priority.medium",
  high: "priority.high",
  urgent: "priority.urgent",
} as const;
