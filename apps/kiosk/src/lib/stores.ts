// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reactive state for the kiosk: live lens data, a ticking clock, and the
// auto-rotation controller that flips between views unless someone is touching
// the screen.

import { writable, derived, get, type Readable } from "svelte/store";
import type { Quest } from "@holons/core/tasks";
import type { WriteStanding } from "@holons/core/holosphere";
import type { LibraryItem } from "@holons/core/library";
import {
  EMPTY_MODERATION,
  filterModerated,
  moderationView,
  type ModerationEntry,
  type ModerationView,
} from "@holons/core/moderation";
import type { Role } from "@holons/core/roles";
import type { Checklist } from "@holons/core/checklists";
import {
  JOIN_PAGES,
  joinGate,
  type JoinGate,
  type JoinGateInput,
  type JoinPage,
} from "@holons/core/onboarding";
import type { ShiftOccurrence, ShiftRsvp } from "@holons/core/shifts";
import type { FlowsWindowChoice } from "@holons/core/flows";
import { surfaceEnabled } from "@holons/core/edition";
import { featureOverrides } from "./edition";
import { EDITION } from "./editionEnv";
import {
  toEvents,
  toBacklog,
  toCompletedTasks,
  toBookingEvents,
  toThings,
  toRoles,
  toChecklists,
  toSuggestions,
  filterBySearch,
  HERE,
} from "./data";
import type { SearchFilter, SearchSuggestions, TaskSort } from "./data";
import type { LinkedCard } from "./cardlink";
import type { DeckState } from "./deck";
import {
  FLIP_INTERVAL_MS,
  RESUME_AFTER_IDLE_MS,
  isPhoneDisplay,
  setPinnedTab,
  resolvePinnedTab,
  setTabOrder,
  setLibraryPref,
  setRolesPref,
  setChecklistsPref,
  setShiftsPref,
  setStockPref,
  setOffersPref,
  setStatusEnabled,
  setFlowsEnabled,
  setTasksEnabled,
  setCalendarEnabled,
  resolveFlowsUnit,
  setFlowsUnit,
  resolveFlowsWindow,
  setFlowsWindow,
  type Scope,
  type TaskViewMode,
  type LibraryViewMode,
  type RolesViewMode,
  type FlowsViewMode,
  type StockViewMode,
  type OffersViewMode,
  type CalendarMode,
  type YearShape,
  type TabPref,
  resolveExtensionPref,
  setExtensionPref,
} from "./config";
import { scopeLocal } from "./scope";
import { shelfCategories, splitSpecs } from "./stock";
import { applyTabOrder, mergeTabOrder, moveId } from "./taborder";
import { modules as extensionModules } from "virtual:holons-view-extensions";
import {
  viewExtensionsOf,
  viewLabel,
  type ViewExtension,
} from "@holons/core/extensions";
import { holonColors } from "./palette";
import { t, type MessageKey } from "./i18n";
import { isIconName, type IconName } from "./icons";

// ── Connection / source data ───────────────────────────────────────────────

export const holonName = writable<string>("");
export const connected = writable<boolean>(false);
/** The holon this kiosk displays — chosen on boot or from Settings. */
export const holonId = writable<string | null>(null);
/**
 * Where this screen's signing key stands with the displayed holon (see
 * `writeAcceptance` in @holons/core/holosphere): `accepted` counts, `held`
 * means the hub has an authority and it is not this key — writes stay on
 * this screen until it does — `open` means nobody is defined yet.
 */
export const writeStanding = writable<"accepted" | "held" | "open" | null>(
  null,
);
/**
 * The full standing — status AND role — that `may(standing, action)` from
 * @holons/core/holosphere weighs an action against: the one table every
 * surface reads to grey out what this key's signature would not count for.
 */
export const standing = writable<WriteStanding | null>(null);

/** Caretaker-set header logo (data URL or image URL); empty → bundled logo. */
export const brandLogo = writable<string>("");
/** Accent colour (hex); applied as the `--teal` family across the UI. */
export const accent = writable<string>("#0e6b66");

/**
 * What the views show — the "Show federated" switch, shared by every view:
 * `all` (this holon's own items) or `networked` (this holon plus its
 * federation partners). Persisted per device; hydrated in `+layout.svelte`.
 */
export const scope = writable<Scope>("all");

/**
 * Whether federation partners are folded into the live subscriptions —
 * exactly "scope is networked". Derived so `+layout.svelte`'s subscription
 * re-pointing keeps working untouched; the derived stores below additionally
 * drop already-received partner records the moment the scope narrows (the
 * subscription's own purge is async).
 */
export const federated = derived(scope, ($s) => $s === "networked");

/**
 * The Holograms switch (Filters sheet): whether cards other holons placed in
 * this one by reference show on the boards. On by default; persisted per
 * device, hydrated in `+layout.svelte`.
 */
export const showHolograms = writable<boolean>(true);

/** The tabs whose boards the Holograms switch narrows (via `scopeView`). */
export const HOLOGRAM_TABS: readonly TabId[] = [
  "tasks",
  "calendar",
  "library",
  "roles",
  "checklists",
];

/** Scope + Holograms together, as `scopeLocal`'s trailing arguments. */
export const scopeView = derived(
  [scope, showHolograms],
  ([$s, $h]) => [$s, $h] as const,
);

/**
 * Caretaker preference for the Library tab (persisted in config). `auto` — the
 * default — shows the tab exactly when the lens has content; an explicit
 * on/off wins. Anything but "off" keeps the library subscription alive in
 * `+layout.svelte` (auto needs the data to decide); `libraryEnabled` below
 * derives the tab's actual visibility.
 */
export const libraryPref = writable<TabPref>("auto");

/**
 * Caretaker preference for the optional Roles tab — same tri-state semantics
 * as `libraryPref`.
 */
export const rolesPref = writable<TabPref>("auto");

/**
 * Caretaker preference for the optional Lists (checklists) tab — same
 * tri-state semantics as `libraryPref`.
 */
export const checklistsPref = writable<TabPref>("auto");

/**
 * Caretaker preference for the optional Shifts tab (Elinor-format community
 * shifts read from a Nostr relay — see $lib/shifts) — same tri-state
 * semantics as `libraryPref`.
 */
export const shiftsPref = writable<TabPref>("auto");

/**
 * Caretaker preference for the optional Stock tab (fungible stock folded
 * from REA events — see $lib/stock) — same tri-state semantics as
 * `libraryPref`: `auto` shows it once the holon keeps any item.
 */
export const stockPref = writable<TabPref>("auto");

/**
 * Caretaker preference for the optional Offers tab (the market: offers
 * matched to needs — see $lib/offers). `auto` shows it once the holon has
 * an offer or a need of its own on the quests lens.
 */
export const offersPref = writable<TabPref>("auto");

/**
 * Whether the optional Status tab (a ranked contribution leaderboard) is shown
 * (a caretaker opt-in, persisted in config). Toggling it adds/removes the tab in
 * `visibleTabs`; the StatusView owns its own data subscriptions, so no aggregator
 * is wired in `+layout.svelte`.
 */
export const statusEnabled = writable<boolean>(false);

/**
 * Whether the optional Flows board (value movement + allocation) is shown.
 * Same shape as `statusEnabled`: a caretaker opt-in rather than one of the
 * tri-state content-driven prefs, because a hub can hold expenses and still not
 * want its finances on a screen by the front door. FlowsView owns its own reads.
 */
export const flowsEnabled = writable<boolean>(false);

/**
 * Whether the Tasks board is shown. On by default (it is the boot view), a
 * caretaker opt-out persisted in config; when it goes, `visibleTabs`'s
 * subscriber below moves the screen to the pin or the first remaining tab.
 */
export const tasksEnabled = writable<boolean>(true);

/** Whether the Calendar is shown — on by default, same shape as `tasksEnabled`. */
export const calendarEnabled = writable<boolean>(true);

/** Federation partner id → display name, for the per-item source chips. */
export const partnerNames = writable<Record<string, string>>({});

/**
 * Every name the resolver has learned, id → name (`$lib/names` fills it).
 * Lives here, not in `$lib/names`, so the card stores below can depend on
 * it without an import cycle: a card is mapped with the short form and
 * re-mapped the moment the person's name arrives.
 */
export const names = writable<ReadonlyMap<string, string>>(new Map());

/**
 * Free-text search from the header bar. Filters the visible content of every
 * view (tasks, calendar, library, roles) through the derived stores below, so
 * one query narrows whatever tab is on screen. Empty ⇒ no filtering.
 */
export const searchQuery = writable<string>("");

/**
 * The facet chips toggled on in the search bar's dropdown — people,
 * categories and holons (`HERE` for this holon's own). Each shows as a token
 * in the bar; any number can be on at once (see `SearchFilter`).
 */
export const searchFacets = writable<Omit<SearchFilter, "text">>({
  people: [],
  categories: [],
  holons: [],
});

/** Text + facets together: what every board narrows by. */
export const searchFilter: Readable<SearchFilter> = derived(
  [searchQuery, searchFacets],
  ([$q, $f]) => ({ text: $q, ...$f }),
);

/** Turn one facet chip on or off. */
export function toggleFacet(
  kind: keyof Omit<SearchFilter, "text">,
  value: string,
): void {
  searchFacets.update((f) => {
    const on = f[kind].some((v) => v.toLowerCase() === value.toLowerCase());
    return {
      ...f,
      [kind]: on
        ? f[kind].filter((v) => v.toLowerCase() !== value.toLowerCase())
        : [...f[kind], value],
    };
  });
}

/** Empty the search bar: text and every facet chip. */
export function clearSearch(): void {
  searchQuery.set("");
  searchFacets.set({ people: [], categories: [], holons: [] });
}

/** Whether the Settings panel is open. */
export const settingsOpen = writable<boolean>(false);

/**
 * How the Tasks view lays out the backlog (wall / list / graph). Persisted
 * per device via config; initialized in `+layout.svelte`.
 */
export const taskViewMode = writable<TaskViewMode>("cards");

/**
 * How the Tasks backlog is ranked (the Sort pill): loved / new / manual.
 * Persisted per device via config; initialized in `+layout.svelte`.
 */
export const taskSort = writable<TaskSort>("loved");

/**
 * The Done switch: whether the Tasks views (wall, list, graph) show completed
 * tasks too, faded, after the open ones. Persisted per device via config;
 * initialized in `+layout.svelte`.
 */
export const showCompleted = writable<boolean>(false);

/** Library layout: card grid / compact list / the user's borrowed things. */
export const libraryViewMode = writable<LibraryViewMode>("cards");

/** Roles layout: today cards / week grid / the user's own roles. */
export const rolesViewMode = writable<RolesViewMode>("cards");

/** Flows layout: the Sankey graph, or the balances. */
export const flowsViewMode = writable<FlowsViewMode>("graph");

/**
 * What the Flows board shows: the unit (`all`, or a track key such as
 * `money:eur`) and the period. One choice for every chart on the board,
 * picked above the first graph or in the Filters sheet, kept per device.
 */
export const flowsUnit = writable<string>(resolveFlowsUnit());
export const flowsWindowChoice =
  writable<FlowsWindowChoice>(resolveFlowsWindow());
/** Opens the holon's currency list from the unit row's ✎ chip — set by the
 *  Flows view while it is on screen, null otherwise. */
export const flowsEditUnits = writable<(() => void) | null>(null);
/** The units the board can draw right now — published by the Flows view.
 *  `disabled`: nothing on the open tab is kept in that unit. */
export const flowsUnitOptions = writable<
  { id: string; label: string; colour?: string; disabled?: boolean }[]
>([]);

export function pickFlowsUnit(id: string): void {
  flowsUnit.set(id);
  setFlowsUnit(id);
}
export function pickFlowsWindow(choice: FlowsWindowChoice): void {
  flowsWindowChoice.set(choice);
  setFlowsWindow(choice);
}

/** Stock layout: the shelf, the reorder list, or the federation moves. */
export const stockViewMode = writable<StockViewMode>("shelf");

/** Offers layout: supply, matches, or demand. */
export const offersViewMode = writable<OffersViewMode>("demand");

/** Calendar window: day / week / month. Persisted per device via config. */
export const calendarMode = writable<CalendarMode>("day");
/** The year window drawn as lines or as one dial (per device). */
export const yearShape = writable<YearShape>("linear");

/**
 * Window of the Library's booking calendar — its own, not the Calendar tab's:
 * the question there is "which stretches is this gone for?", which the month
 * grid answers, so it opens on the month and remembers separately.
 */
export const libraryCalendarMode = writable<CalendarMode>("month");

/**
 * Everyone's progress through the Choose deck, keyed by `deckKey(hub, person)`
 * ($lib/deck): which cards they dealt with — skipped, joined, or liked — and
 * the frozen order theirs were dealt in. One entry per hub and person, so a
 * shared screen never hands someone the previous visitor's deck and a hub
 * switch can't hide a card over a colliding id. A module store (not component
 * state) because tab auto-rotation remounts the Tasks view every flip;
 * deliberately never persisted, so skipped cards return next session.
 */
export const swipeDecks = writable<Map<string, DeckState>>(new Map());

/**
 * Whether the Tasks "Choose" deck is open full screen over the board. The
 * layout mirrors it in the path (`/<holon>/choose`) so the deck is a direct
 * link — and opens it on boot when the URL names it.
 */
export const chooseOpen = writable<boolean>(false);

/**
 * How many cards the Choose deck can deal (the open tasks not blocked by
 * others). TasksView keeps it current while mounted; the pills band shows
 * the Choose pill beside Filters and the view while it is above zero.
 */
export const chooseCount = writable<number>(0);

/** Open the Choose deck. */
export function openChoose(): void {
  chooseOpen.set(true);
}

// ── Transient notice (toast) ───────────────────────────────────────────────
//
// One-line feedback for taps that can't proceed (e.g. completing a task you
// haven't joined). Auto-dismisses; each new notice replaces the previous one.

export const notice = writable<string | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

/** Show a transient notice for `ms` (default ~3.5s). */
export function showNotice(text: string, ms = 3500): void {
  if (noticeTimer) clearTimeout(noticeTimer);
  notice.set(text);
  noticeTimer = setTimeout(() => {
    notice.set(null);
    noticeTimer = null;
  }, ms);
}

/** Whether the user menu (account / dashboard / settings) is open. */
export const userMenuOpen = writable<boolean>(false);

/** Whether the "Your key" sheet (npub, secret key, encrypted backup) is open. */
export const keySheetOpen = writable<boolean>(false);

export const rawQuests = writable<Quest[]>([]);

/** The quest whose key (`id`, else `title`) is `id`, from the raw store. */
export function questById(id: string): Quest | undefined {
  return get(rawQuests).find((x) => String(x.id ?? x.title) === id);
}
export const rawLibrary = writable<LibraryItem[]>([]);
/**
 * The `stock` lens as it streams in: item specs, ours and the partners' we
 * receive it from (split by `_federation.origin` in $lib/stock). Levels are
 * never stored — the Stock view folds them from `rea_events` itself.
 */
export const rawStock = writable<unknown[]>([]);
export const rawRoles = writable<Role[]>([]);
export const rawChecklists = writable<Checklist[]>([]);

// ── Moderation (the signed-in person's own blocks and hidden cards) ──────
// Fed by $lib/moderation; every board below reads the raw lenses through
// core's `filterModerated`, so a blocked person's cards — and their faces on
// other cards — leave this person's screens, and a reported card leaves the
// reporter's. Nobody else's view changes.

/** The person's entries (withdrawn ones included, for merging). */
export const moderationEntries = writable<ModerationEntry[]>([]);

/** What the boards filter against. */
export const moderation: Readable<ModerationView> = derived(
  moderationEntries,
  ($e) => ($e.length ? moderationView($e) : EMPTY_MODERATION),
);

function moderated<T>(raw: Readable<T[]>, lens: string): Readable<T[]> {
  return derived([raw, moderation, holonId], ([$r, $m, $h]) =>
    filterModerated($r, $m, { holon: $h ?? "", lens }),
  );
}

/** The lenses as the boards see them: raw, minus what this person moderated away. */
export const viewQuests = moderated(rawQuests, "quests");
export const viewLibrary = moderated(rawLibrary, "library");
export const viewRoles = moderated(rawRoles, "roles");
export const viewChecklists = moderated(rawChecklists, "checklists");

/**
 * The displayed holon's shift schedule — occurrences and resolved signups —
 * as last built from the `shifts` and `shifts_rsvp` lenses ($lib/shifts owns
 * the feed). Already windowed to the upcoming horizon.
 *
 * These ARE Holosphere records now, decoded from the NIP-52 events Elinor
 * publishes rather than from the kind-30078 envelope. They are still kept out
 * of the federation, scope and watchdog machinery: the lens is read-only on
 * its wire and refuses the hologram and propagation paths that machinery
 * drives, because a standard kind's `d` tag cannot carry a scalespace copy.
 */
export const rawShifts = writable<{
  occurrences: ShiftOccurrence[];
  rsvps: ShiftRsvp[];
}>({ occurrences: [], rsvps: [] });

/**
 * pubkey → display name for shift participants, from kind-31926 identity
 * attestations on the shift relay ($lib/shifts owns the lookup). Pubkeys
 * missing here render as a hex prefix.
 */
export const shiftNames = writable<Map<string, string>>(new Map());

/**
 * pubkey → person identifier from the same kind-31926 attestations — the
 * identity collapse for RSVP resolution: one person may hold several keys
 * (Elinor's plus the Holons-derived one), and their status on a shift is
 * the newest RSVP across ALL of them. Without this map a cancel made under
 * a sibling key would leave the board showing the person enrolled.
 */
export const shiftIdentity = writable<Map<string, string>>(new Map());

/**
 * False until the first schedule fetch for the current holon settles (with
 * data or empty), so the Shifts view can show "reading…" instead of a
 * misleading empty state during the initial relay round-trip.
 */
export const shiftsLoaded = writable<boolean>(false);

/**
 * Wall-clock time of the last live emission per lens, stamped by the layout's
 * subscription callbacks. This is the heartbeat the write-echo watchdog reads:
 * a successful LOCAL write must echo through its lens subscription within a
 * couple of seconds (same local store, same process), so a write with no
 * emission after it proves the subscription has gone deaf — the one failure
 * that otherwise looks exactly like "the app stopped updating" and silently
 * eats every remote update too. Plain object, not a store: the watchdog polls
 * it point-in-time; nothing renders from it.
 */
export const lensEmitAt: Record<
  "quests" | "library" | "roles" | "checklists" | "stock",
  number
> = {
  quests: 0,
  library: 0,
  roles: 0,
  checklists: 0,
  stock: 0,
};

// Scope narrows the raw records first (dropping partner copies outside the
// networked scope, and holograms while the Holograms switch is off), then
// search filters the view models.
// The translator is a derived input everywhere a view model bakes display
// text ("Untitled" fallbacks), so a language switch recomputes the boards.
// `holonColors` is a dep everywhere a foreign card carries its source holon's
// colour, so a caretaker choosing a colour re-tints the cards live.
// `names` is a dep wherever a card carries people: the people are named at
// mapping time, so a name learned later (a key's kind 0) re-maps the cards.
export const events = derived(
  [viewQuests, partnerNames, searchFilter, scopeView, t, holonColors, names],
  ([$q, $n, $query, $s, $t, $c]) =>
    filterBySearch(toEvents(scopeLocal($q, ...$s), $n, $t, $c), $query),
);
export const backlog = derived(
  [
    viewQuests,
    partnerNames,
    searchFilter,
    scopeView,
    taskSort,
    t,
    holonColors,
    names,
  ],
  ([$q, $n, $query, $s, $sort, $t, $c]) =>
    filterBySearch(toBacklog(scopeLocal($q, ...$s), $n, $sort, $t, $c), $query),
);
// The completed tasks, while the Done switch is on (empty otherwise, so the
// views pay nothing for it). Scope and search narrow them like the backlog.
export const completedTasks = derived(
  [
    showCompleted,
    viewQuests,
    partnerNames,
    searchFilter,
    scopeView,
    t,
    holonColors,
    names,
  ],
  ([$on, $q, $n, $query, $s, $t, $c]) =>
    $on
      ? filterBySearch(
          toCompletedTasks(scopeLocal($q, ...$s), $n, $t, $c),
          $query,
        )
      : [],
);
// The clock (ticked by `startClock`, below) — declared here because the
// library's cards follow it.
export const now = writable<Date>(new Date());
/**
 * The clock at minute grain — what time-dependent boards derive from, so a
 * booking that starts or ends flips its card without re-deriving every second.
 */
export const minute = derived(now, ($n) => Math.floor($n.getTime() / 60_000));

export const things = derived(
  [
    viewLibrary,
    partnerNames,
    searchFilter,
    scopeView,
    t,
    holonColors,
    minute,
    names,
  ],
  ([$l, $n, $query, $s, $t, $c, $m]) =>
    filterBySearch(
      toThings(scopeLocal($l, ...$s), $n, $t, $c, new Date($m * 60_000)),
      $query,
    ),
);
// The library's bookings as calendar spans — what the Library's calendar
// layout renders (through the same CalendarView the Calendar tab uses). No
// translator input: a booking's title is the item's own name, so there is no
// display text to re-resolve on a language switch.
export const bookingEvents = derived(
  [viewLibrary, partnerNames, searchFilter, scopeView, holonColors, names],
  ([$l, $n, $query, $s, $c]) =>
    filterBySearch(toBookingEvents(scopeLocal($l, ...$s), $n, $c), $query),
);
export const roleCards = derived(
  [viewRoles, partnerNames, searchFilter, scopeView, t, holonColors, names],
  ([$r, $n, $query, $s, $t, $c]) =>
    filterBySearch(toRoles(scopeLocal($r, ...$s), $n, $t, $c), $query),
);
export const checklistCards = derived(
  [viewChecklists, partnerNames, searchFilter, scopeView, holonColors],
  ([$c, $n, $query, $s, $col]) =>
    filterBySearch(toChecklists(scopeLocal($c, ...$s), $n, $col), $query),
);
// Tap-to-filter chips for the search dropdown, derived from the *unqueried*
// view models so the list stays stable while a query narrows the boards —
// but scope-filtered, so local scopes don't suggest partner people/categories.
export const searchSuggestions: Readable<SearchSuggestions> = derived(
  [viewQuests, viewLibrary, viewRoles, rawStock, partnerNames, scopeView, t],
  ([$q, $l, $r, $st, $n, $s, $t]) => {
    const base = toSuggestions(
      toEvents(scopeLocal($q, ...$s), $n, $t),
      toBacklog(scopeLocal($q, ...$s), $n, undefined, $t),
      toRoles(scopeLocal($r, ...$s), $n, $t),
      toThings(scopeLocal($l, ...$s), $n, $t),
    );
    // The shelf's categories join the chips so the Stock tab can be
    // narrowed by category with one tap, like the task wall.
    const categories = [
      ...new Set([...base.categories, ...shelfCategories(splitSpecs($st).own)]),
    ].sort((a, b) => a.localeCompare(b));
    return { ...base, categories };
  },
);

/** A facet holon chip's name: this holon's own name for `HERE`. */
export const facetHolonName = derived(
  [searchSuggestions, holonName],
  ([$s, $h]) =>
    (id: string): string =>
      id === HERE
        ? $h || "·"
        : ($s.holons.find((x) => x.id === id)?.name ?? id.slice(0, 8)),
);

/** The search bar's text and chips in one line, for "nothing matches …". */
export const searchLabel = derived(
  [searchFilter, facetHolonName],
  ([$f, $name]) =>
    [$f.text.trim(), ...$f.holons.map($name), ...$f.categories, ...$f.people]
      .filter(Boolean)
      .join(" · "),
);

/**
 * Whether the board may render. False while a holon's initial data burst is
 * still streaming in from the relays; the layout flips it true once that settles, so
 * the active view mounts a single time on the full set and its entrance
 * animation plays cleanly — exactly like a tab switch (which remounts on
 * already-loaded data) — instead of animating cards one-by-one as they arrive.
 */
export const boardReady = writable<boolean>(false);

/**
 * Whether the bound holon's first quests pull from the relays has finished.
 * Until then an empty board is "still reading", never "the backlog is clear":
 * a cold pull can take many seconds, and the reveal does not wait for it.
 */
export const questsPulled = writable<boolean>(false);

// ── Detail / zoom selection ────────────────────────────────────────────────
//
// Clicking any post-it or card "brings it forward" into the DetailModal. The
// selection carries the full source record (not the view-model) so the modal
// can show every field and write edits straight back.

export type Selection =
  // `isNew` marks a draft built locally (e.g. long-press on the calendar) that
  // hasn't been written to Holosphere yet — the detail modal opens straight in
  // edit mode and Cancel discards it instead of leaving a phantom card.
  // `occurrence` is the stored start of the one occurrence of a recurring
  // series that was tapped (see `CalendarEvent.occurrence`): the card shows
  // that date and "done" ticks off just that occurrence.
  | { kind: "event"; quest: Quest; isNew?: boolean; occurrence?: string }
  | { kind: "task"; quest: Quest; isNew?: boolean; occurrence?: string }
  | { kind: "thing"; item: LibraryItem }
  | null;

export const selection = writable<Selection>(null);

/**
 * A task completion awaiting participant confirmation. Set by the board ✓ or the
 * detail modal; the shared CompleteConfirm popup lets the user confirm who took
 * part (for honest REA accounting) and then calls `onConfirm` with the adjusted
 * task to actually record + animate the completion.
 */
export type CompletionRequest = {
  task: Quest;
  onConfirm: (adjustedTask: Quest) => void;
} | null;
export const completionRequest = writable<CompletionRequest>(null);

/** When true, the next quest opened in the DetailModal starts in edit mode. */
export const editOnOpen = writable<boolean>(false);

/**
 * Open a quest (calendar event or backlog task) by id, looked up live.
 * Returns whether the record was known (a deep link retries until it is).
 */
export function openQuest(
  id: string,
  kind: "event" | "task",
  occurrence?: string,
): boolean {
  const q = questById(id);
  if (q)
    selection.set(
      occurrence ? { kind, quest: q, occurrence } : { kind, quest: q },
    );
  return !!q;
}

/** Open a library thing by id, looked up live. Returns whether it was known. */
export function openThing(id: string): boolean {
  const item = get(rawLibrary).find((x) => String(x.id ?? "") === id);
  if (item) selection.set({ kind: "thing", item });
  return !!item;
}

export function closeDetail(): void {
  selection.set(null);
}

// ── Tabs ─────────────────────────────────────────────────────────────────--

// Labels are catalog keys resolved with `$t` where they render, so a language
// switch re-labels the tabs live (a module const must never freeze a
// translated string).
const BUILTIN_TABS = [
  { id: "tasks", labelKey: "tabs.tasks", icon: "pencil" },
  { id: "calendar", labelKey: "tabs.calendar", icon: "calendar" },
  { id: "shifts", labelKey: "tabs.shifts", icon: "hourglass" },
  { id: "library", labelKey: "tabs.library", icon: "box" },
  { id: "checklists", labelKey: "tabs.checklists", icon: "check-square" },
  { id: "roles", labelKey: "tabs.roles", icon: "badge" },
  { id: "status", labelKey: "tabs.status", icon: "crown" },
  { id: "flows", labelKey: "tabs.flows", icon: "swap" },
  { id: "stock", labelKey: "tabs.stock", icon: "shelf" },
  { id: "offers", labelKey: "tabs.offers", icon: "target" },
] as const satisfies readonly {
  id: string;
  labelKey: MessageKey;
  icon: IconName;
}[];

/** A tab this repository holds. */
export type BuiltinTabId = (typeof BUILTIN_TABS)[number]["id"];

/** Any tab on the strip: ours, or one a view extension adds (its own id). */
// eslint-disable-next-line @typescript-eslint/ban-types
export type TabId = BuiltinTabId | (string & {});

/** One tab of the strip. Ours are named by a catalog key, an extension's by itself. */
export interface Tab {
  id: TabId;
  icon: IconName;
  labelKey?: MessageKey;
  label?: ViewExtension["label"];
}

/**
 * Other words a link may use for a tab: `/lists` opens Checklists, `/quests`
 * opens Tasks, `/need` (or `/needs`) opens Needs & Offers. Read on the way
 * in only — the address bar always shows the tab's own id.
 */
export const TAB_ALIASES: Readonly<Record<string, BuiltinTabId>> = {
  lists: "checklists",
  quests: "tasks",
  need: "offers",
  needs: "offers",
};

/**
 * The screens this build was given from outside the repository
 * (`HOLONS_VIEW_EXTENSIONS`, see `@holons/core/extensions`) — none unless the
 * deployment names some. An extension can never take a word the kiosk's own
 * paths use.
 */
export const EXTENSION_VIEWS: readonly ViewExtension[] = viewExtensionsOf(
  extensionModules,
  [
    ...BUILTIN_TABS.map((t) => t.id),
    ...Object.keys(TAB_ALIASES),
    ...JOIN_PAGES,
    "choose",
  ],
);

/** The extension behind a tab, or null for one of ours. */
export function extensionOf(id: string | null): ViewExtension | null {
  return EXTENSION_VIEWS.find((v) => v.id === id) ?? null;
}

/** Every tab there is: ours, then the extensions'. */
export const TABS: readonly Tab[] = [
  ...BUILTIN_TABS,
  ...EXTENSION_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    icon: v.icon && isIconName(v.icon) ? v.icon : ("grid" as IconName),
  })),
];

/** A tab's name in the language on screen. */
export function tabLabel(
  tab: Pick<Tab, "labelKey" | "label"> | undefined,
  translate: (key: MessageKey) => string,
  language: string,
): string {
  if (tab?.labelKey) return translate(tab.labelKey);
  return tab?.label ? viewLabel({ label: tab.label }, language) : "";
}

/** Which extension screens the holon on screen has (asked when it changes). */
export const extensionHas = writable<Record<string, boolean>>({});

/** The caretaker's choice per extension tab; absent = `auto` (shown where the holon has it). */
export const extensionPrefs = writable<Record<string, TabPref>>(
  Object.fromEntries(
    EXTENSION_VIEWS.map((v) => [v.id, resolveExtensionPref(v.id)]),
  ),
);

/** The extension tabs on the strip right now. */
export const extensionsShown = derived(
  [extensionHas, extensionPrefs],
  ([$has, $prefs]) =>
    new Set(
      EXTENSION_VIEWS.filter((v) => {
        const pref = $prefs[v.id] ?? "auto";
        return pref === "on" || (pref === "auto" && $has[v.id] === true);
      }).map((v) => v.id),
    ),
);

/**
 * The caretaker's tab order (persisted per device, see `resolveTabOrder`):
 * ids in strip order, empty for the default. Set by dragging tabs on the
 * strip; `orderedTabs` applies it, `visibleTabs` filters it.
 */
export const tabOrder = writable<string[]>([]);

/** Every tab in the caretaker's order, hidden ones included. */
export const orderedTabs = derived(tabOrder, ($order) =>
  applyTabOrder(TABS, $order),
);

/**
 * Commit a new order of the tabs currently on the strip — what a drag on the
 * tab bar produces. Hidden tabs keep their slots (`mergeTabOrder`), and the
 * result persists so the strip reads the same after a power-cycle.
 */
export function reorderTabs(visibleIds: readonly TabId[]): void {
  const full = get(orderedTabs).map((t) => t.id);
  const next = mergeTabOrder(full, visibleIds);
  if (next.every((id, i) => id === full[i])) return;
  tabOrder.set(next);
  setTabOrder(next);
}

/**
 * Whether the Library / Roles tab is actually shown: an explicit caretaker
 * choice wins; `auto` (the default) follows the content, so a hub that stocks
 * a library or defines roles gets those tabs without any setup, and an empty
 * lens doesn't waste a rotation slot. An explicitly-enabled tab shows even
 * while empty (its view has an empty state), so the board never silently drops
 * a tab the caretaker turned on.
 */
export const libraryEnabled = derived(
  [libraryPref, rawLibrary],
  ([$pref, $items]) =>
    $pref === "on" || ($pref === "auto" && $items.length > 0),
);
export const rolesEnabled = derived(
  [rolesPref, rawRoles],
  ([$pref, $items]) =>
    $pref === "on" || ($pref === "auto" && $items.length > 0),
);
export const checklistsEnabled = derived(
  [checklistsPref, rawChecklists],
  ([$pref, $items]) =>
    $pref === "on" || ($pref === "auto" && $items.length > 0),
);
export const shiftsEnabled = derived(
  [shiftsPref, rawShifts],
  ([$pref, $s]) =>
    $pref === "on" || ($pref === "auto" && $s.occurrences.length > 0),
);
// Content-driven on OUR specs only: a partner's shelf folding in must not
// open a tab on a board that keeps nothing itself.
export const stockEnabled = derived(
  [stockPref, rawStock],
  ([$pref, $items]) =>
    $pref === "on" ||
    ($pref === "auto" &&
      $items.some(
        (r) =>
          !(r as { _federation?: { origin?: unknown } } | null)?._federation
            ?.origin,
      )),
);

// Content-driven on the holon's OWN market items: an offer or a need of
// its own on the quests lens (partner copies alone do not open the tab).
export const offersEnabled = derived(
  [offersPref, rawQuests],
  ([$pref, $items]) =>
    $pref === "on" ||
    ($pref === "auto" &&
      $items.some((q) => {
        const r = q as {
          type?: unknown;
          _federation?: { origin?: unknown };
          _hologram?: unknown;
        } | null;
        return (
          (r?.type === "offer" || r?.type === "need") &&
          !r?._federation?.origin &&
          !r?._hologram
        );
      })),
);

/**
 * The one service this screen is, when the kiosk was opened as a Telegram
 * Mini App for it (see miniapp.ts) — null on an ordinary board. Set once on
 * boot. It narrows the tabs to that view and stops rotation and pin snap-back.
 */
export const appService = writable<TabId | null>(null);

/**
 * The page the URL names instead of the board — `/<holon>/dna` (the front
 * page), `/<holon>/apply` (the walk), `/<holon>/onboarding` — or null. Set
 * by the layout from the path on boot and after every navigation.
 */
export const explicitPage = writable<JoinPage | null>(null);

/**
 * What the layout learnt about the key on screen and the holon, for the
 * gate: the logged-in key, its standing, whether its request is in, and
 * whether the holon has a front to show a newcomer. Null until read (and
 * again on every new holon).
 */
export const gateFacts = writable<Omit<JoinGateInput, "explicit"> | null>(null);

/**
 * What the holon's page shows: its board, its front page, the walk, or the
 * key's onboarding — core's `joinGate`, from the URL and the facts. A wall
 * display nobody logged into keeps its board.
 */
export const joinPage: Readable<JoinGate> = derived(
  [explicitPage, gateFacts],
  ([$explicit, $facts]) => joinGate({ ...($facts ?? {}), explicit: $explicit }),
);

/** The board is replaced by a page (front, walk or onboarding). */
export const boardGated: Readable<boolean> = derived(
  joinPage,
  ($p) => $p !== "board",
);

/**
 * Leaving the page for the board would show the board: the same gate
 * without the URL's page says so. False while a key that is not linked would
 * only be sent back to the front page.
 */
export const boardBehind: Readable<boolean> = derived(
  gateFacts,
  ($facts) => joinGate({ ...($facts ?? {}), explicit: null }) === "board",
);

/**
 * Ask the layout to re-read where this key stands now — the onboarding
 * screen bumps it when it sees the key linked, so the board opens at once
 * instead of at the next scheduled re-check.
 */
export const standingRecheck = writable(0);

/**
 * Tabs actually shown: Tasks unless the caretaker switched it off; Library,
 * Lists, Roles, and Shifts per their (possibly content-driven) visibility
 * above; Status and Flows only when the caretaker enabled them.
 */
export const visibleTabs = derived(
  [
    orderedTabs,
    tasksEnabled,
    calendarEnabled,
    libraryEnabled,
    checklistsEnabled,
    rolesEnabled,
    shiftsEnabled,
    statusEnabled,
    flowsEnabled,
    stockEnabled,
    offersEnabled,
    appService,
    featureOverrides,
    extensionsShown,
  ],
  ([
    $tabs,
    $tasks,
    $calendar,
    $library,
    $checklists,
    $roles,
    $shifts,
    $status,
    $flows,
    $stock,
    $offers,
    $app,
    $overrides,
    $extensions,
  ]) =>
    // The holon's module toggles gate first (core's community feature
    // table); a Mini App is then its one service, whatever this
    // device's switches say, and otherwise per-device preferences narrow.
    $app
      ? $tabs.filter(
          (t) => t.id === $app && surfaceEnabled(EDITION, t.id, $overrides),
        )
      : $tabs.filter(
          (t) =>
            surfaceEnabled(EDITION, t.id, $overrides) &&
            (t.id !== "tasks" || $tasks) &&
            (t.id !== "calendar" || $calendar) &&
            (t.id !== "library" || $library) &&
            (t.id !== "checklists" || $checklists) &&
            (t.id !== "roles" || $roles) &&
            (t.id !== "shifts" || $shifts) &&
            (t.id !== "status" || $status) &&
            (t.id !== "flows" || $flows) &&
            (t.id !== "stock" || $stock) &&
            (t.id !== "offers" || $offers) &&
            (!extensionOf(t.id) || $extensions.has(t.id)),
        ),
);

/** The tabs a caretaker could add back: in order, not currently shown. */
export const hiddenTabs = derived(
  [orderedTabs, visibleTabs, featureOverrides],
  ([$all, $shown, $overrides]) =>
    // A module the holon's admins switched off is not the caretaker's to add back.
    $all.filter(
      (t) =>
        surfaceEnabled(EDITION, t.id, $overrides) &&
        !$shown.some((s) => s.id === t.id),
    ),
);

/**
 * Show or hide one tab — the single path behind the Settings switches and
 * the strip's own "+" / ✕. Content-driven tabs (library, lists, roles,
 * shifts) get an explicit on/off that overrides their `auto`; the opt-in
 * boards (status, flows) and the opt-out ones (tasks, calendar) flip their
 * flag. Everything persists per device. (The Status framing modal is the
 * caller's job — this only records the decision.)
 */
export function setTabShown(id: TabId, on: boolean): void {
  const pref: TabPref = on ? "on" : "off";
  // A tab that joins the strip always lands at its end, never back in its
  // default (or remembered) slot in the middle.
  if (on && !get(visibleTabs).some((t) => t.id === id)) {
    const full = get(orderedTabs).map((t) => t.id);
    const next = moveId(full, id, full.length);
    tabOrder.set(next);
    setTabOrder(next);
  }
  switch (id) {
    case "library":
      setLibraryPref(pref);
      libraryPref.set(pref);
      break;
    case "roles":
      setRolesPref(pref);
      rolesPref.set(pref);
      break;
    case "checklists":
      setChecklistsPref(pref);
      checklistsPref.set(pref);
      break;
    case "shifts":
      setShiftsPref(pref);
      shiftsPref.set(pref);
      break;
    case "stock":
      setStockPref(pref);
      stockPref.set(pref);
      break;
    case "offers":
      setOffersPref(pref);
      offersPref.set(pref);
      break;
    case "status":
      setStatusEnabled(on);
      statusEnabled.set(on);
      break;
    case "flows":
      setFlowsEnabled(on);
      flowsEnabled.set(on);
      break;
    case "tasks":
      setTasksEnabled(on);
      tasksEnabled.set(on);
      break;
    case "calendar":
      setCalendarEnabled(on);
      calendarEnabled.set(on);
      break;
    default:
      if (extensionOf(id)) {
        setExtensionPref(id, pref);
        extensionPrefs.update((all) => ({ ...all, [id]: pref }));
      }
  }
}

// A persisted pin from a previous session, validated against the known tabs.
const savedPin = resolvePinnedTab();
const initialPin: TabId | null = TABS.some((t) => t.id === savedPin)
  ? (savedPin as TabId)
  : null;

/**
 * The view a board rests on when nothing picked one: no pin, no deep link,
 * or the active tab just vanished. The Tasks wall — the work at hand, with
 * today's hours beside it to schedule into — rather than whatever tab
 * happens to lead the strip.
 */
export const DEFAULT_TAB: TabId = "tasks";

/** The active view — the kiosk opens on its pinned tab, else the Tasks wall. */
export const activeTab = writable<TabId>(initialPin ?? DEFAULT_TAB);

/**
 * A deep-linked tab (URL path) whose view is content-driven and not visible
 * yet — `/shifts` before the relay fetch lands, `/library` before the lens
 * streams in. Held until the tab appears in `visibleTabs`, which then
 * activates it and spends the request; a human tap clears it instead (their
 * choice wins over the URL's ask).
 */
export const requestedTab = writable<TabId | null>(null);

/**
 * A deep-linked card (`?task=`, `?event=`, `?thing=`, see cardlink.ts) whose
 * record hasn't streamed in yet. Held until the quests/library lens delivers
 * it, which then opens it in the DetailModal and spends the ask; a human tap
 * on any card clears it instead (their choice wins over the URL's).
 */
export const pendingCard = writable<LinkedCard | null>(null);

/**
 * The tab the kiosk is pinned to, or null to auto-rotate. While pinned the
 * screen rests on this view: rotation is suspended and, once everyone walks
 * away, the board snaps back to it. Long-press a tab to (un)pin; persisted via
 * config so it survives a power-cycle.
 */
export const pinnedTab = writable<TabId | null>(initialPin);

// ── Clock ──────────────────────────────────────────────────────────────────

let clockTimer: ReturnType<typeof setInterval> | null = null;

export function startClock(): () => void {
  if (clockTimer) return () => {};
  clockTimer = setInterval(() => now.set(new Date()), 1000);
  return () => {
    if (clockTimer) clearInterval(clockTimer);
    clockTimer = null;
  };
}

// ── Auto-rotation ────────────────────────────────────────────────────────--
//
// The kiosk advances one tab every FLIP_INTERVAL_MS — but only once the screen
// is truly unattended: RESUME_AFTER_IDLE_MS of stillness while the page is
// visible. Boot counts as activity (someone just opened it), and a hidden
// browser tab never accrues idle time — the countdown restarts from zero when
// the page is revealed. `flipAt` drives the thin progress bar so the screen
// telegraphs the next move.

/** True once the screen is unattended (also on displays that never flip). */
export const rotating = writable<boolean>(false);
/** Wall-clock time (ms) of the next scheduled flip, or null while paused. */
export const flipAt = writable<number | null>(null);

/**
 * Whether this display auto-rotates at all. Phones never do — a handheld
 * screen flipping views under your thumb is disorienting; tablets and wall
 * displays keep the kiosk behaviour. Decided once on boot (startRotation);
 * the header hides the flip-progress rail when it's off.
 */
export const autoRotates = writable<boolean>(true);

/**
 * When true, auto-rotation is suspended regardless of the resume timer —
 * a view holds this while an overlay it owns is open (e.g. the Status score
 * breakdown) so the screen can't flip out from under someone reading it.
 */
export const rotationHold = writable<boolean>(false);

/**
 * The active view's settings, offered to the pills band (GlobalPills) as
 * one gear: a view that has something to set registers its opener while it
 * is mounted and clears it on the way out (see `offerSettings`). The view
 * keeps the sheet itself and any gate in front of it (a login prompt, say);
 * the band only offers the tap.
 */
export interface ViewSettings {
  labelKey: MessageKey;
  open: () => void;
}
export const viewSettings = writable<ViewSettings | null>(null);

/**
 * Register `entry` as the active view's settings for as long as the caller
 * is mounted. Returns the teardown, which clears the band only if the entry
 * is still ours — the next view may already have registered its own.
 */
export function offerSettings(entry: ViewSettings): () => void {
  viewSettings.set(entry);
  return () => viewSettings.update((v) => (v === entry ? null : v));
}

let tickTimer: ReturnType<typeof setInterval> | null = null;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleFlip() {
  // A pinned kiosk or a phone never advances, so don't arm the progress bar.
  if (get(pinnedTab) || !get(autoRotates)) {
    flipAt.set(null);
    return;
  }
  flipAt.set(Date.now() + FLIP_INTERVAL_MS);
}

function advance() {
  if (get(pinnedTab) || !get(autoRotates)) return; // parked / handheld — never rotate
  const tabs = get(visibleTabs);
  if (!tabs.length) return;
  const i = tabs.findIndex((t) => t.id === get(activeTab));
  activeTab.set(tabs[(i + 1) % tabs.length].id);
  scheduleFlip();
}

function pauseRotation() {
  rotating.set(false);
  flipAt.set(null);
  if (resumeTimer) clearTimeout(resumeTimer);
  resumeTimer = null;
}

/** Restart the unattended countdown: rotation resumes after a full
 *  RESUME_AFTER_IDLE_MS of visible stillness from now. */
function armResume() {
  if (resumeTimer) clearTimeout(resumeTimer);
  resumeTimer = setTimeout(() => {
    rotating.set(true);
    // A pinned kiosk snaps back to its view once everyone has walked away
    // (a Mini App to its service, over any pin this device holds).
    const pin = get(appService) ?? get(pinnedTab);
    if (pin) activeTab.set(pin);
    scheduleFlip();
  }, RESUME_AFTER_IDLE_MS);
}

/** Begin the rotation loop. Returns a teardown function. */
export function startRotation(): () => void {
  autoRotates.set(!isPhoneDisplay() && !get(appService));
  // Boot counts as activity — someone just opened or woke the page — so start
  // attended and let the countdown promote the screen to unattended.
  pauseRotation();
  if (typeof document === "undefined" || !document.hidden) armResume();
  tickTimer = setInterval(() => {
    // Never flip while a detail is zoomed forward or a view holds rotation open
    // (an open overlay) — that would yank the card out from under whoever's
    // reading or editing it. A hidden page never flips either.
    if (typeof document !== "undefined" && document.hidden) return;
    if (!get(rotating) || get(selection) != null || get(rotationHold)) return;
    const at = get(flipAt);
    if (at != null && Date.now() >= at) advance();
  }, 250);
  // Time on another browser tab must not count toward the unattended
  // countdown: freeze while hidden, restart the full countdown on reveal.
  const onVisibility = () => {
    if (document.hidden) pauseRotation();
    else armResume();
  };
  if (typeof document !== "undefined")
    document.addEventListener("visibilitychange", onVisibility);
  return () => {
    if (typeof document !== "undefined")
      document.removeEventListener("visibilitychange", onVisibility);
    if (tickTimer) clearInterval(tickTimer);
    if (resumeTimer) clearTimeout(resumeTimer);
    tickTimer = null;
    resumeTimer = null;
  };
}

/**
 * Call on any user interaction: pause rotation and arm the rotation-resume
 * timer so the screen self-advances again once everyone walks away.
 */
export function noteInteraction() {
  pauseRotation();
  armResume();
}

/** Manually select a tab by id (also counts as an interaction). */
export function selectTab(id: TabId) {
  requestedTab.set(null); // a tap outranks a pending deep-link ask
  activeTab.set(id);
  noteInteraction();
}

/**
 * Long-press handler: pin the kiosk to a tab (parking it there, no rotation) or
 * unpin if it's already the pinned one. Persisted so the park survives a reload.
 */
export function togglePin(id: TabId) {
  const next = get(pinnedTab) === id ? null : id;
  pinnedTab.set(next);
  setPinnedTab(next);
  if (next) activeTab.set(next);
  // Either way the long-press itself was an interaction: stay paused and let
  // noteInteraction's countdown bring rotation back once everyone walks away.
  pauseRotation();
  armResume();
}

/** 0…1 progress toward the next flip, for the header indicator. */
export const flipProgress: Readable<number> = derived(
  [flipAt, now],
  ([$flipAt]) => {
    if ($flipAt == null) return 0;
    const remaining = $flipAt - Date.now();
    return Math.max(0, Math.min(1, 1 - remaining / FLIP_INTERVAL_MS));
  },
);

// With `auto` tab preferences the Library/Roles tabs come and go as their
// content streams in, so the active tab can be invalidated under the screen.
// Keep it coherent: a pinned tab that (re)appears reclaims an unattended
// screen (a pinned kiosk must not be stranded on the boot fallback once its
// view's data arrives), and an active tab that vanished falls back to the pin
// (else the default view, else the first visible tab). Module-lifetime subscription — these are app
// singletons, so it is never torn down. (Declared last: the callback runs
// synchronously on subscribe and reads stores defined above.)
visibleTabs.subscribe((tabs) => {
  const has = (id: TabId | null) => tabs.some((t) => t.id === id);
  // A deep-linked tab that just appeared (its data arrived) claims the
  // screen — fulfilling the URL's explicit ask — and the request is spent.
  const req = get(requestedTab);
  if (req && has(req)) {
    requestedTab.set(null);
    if (get(activeTab) !== req) activeTab.set(req);
    return;
  }
  const pin = get(pinnedTab);
  const cur = get(activeTab);
  if (pin && has(pin) && cur !== pin && get(rotating)) {
    activeTab.set(pin);
  } else if (!has(cur)) {
    activeTab.set(
      pin && has(pin)
        ? pin
        : has(DEFAULT_TAB)
          ? DEFAULT_TAB
          : (tabs[0]?.id ?? DEFAULT_TAB),
    );
  }
});
