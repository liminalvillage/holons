<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The single pills band for the whole kiosk: one Filters button (what the
  // board shows and in which order — Federated, the Tasks views' Done and
  // Sort — gathered in FilterSheet), on Tasks the Choose pill beside it (the
  // backlog one card at a time), the active tab's own Layout segments,
  // and — at the right edge — the active tab's settings and the full-screen
  // toggle. Rendered once by the
  // page shell — outside the tab-keyed view mount, so switching tabs swaps
  // the segments without replaying the entrance animation.
  //
  // A view's settings live here, not in the boards: a view that has
  // something to set (the calendar's feeds, the allocation split, the shift
  // plan, the value equation) registers its opener in `viewSettings` while
  // it is mounted, and the band shows one sliders button for it. The view
  // keeps the sheet itself and any gate in front of it (a login prompt,
  // say) — the band only offers the tap. A view with nothing of its own to
  // set shows none: the holon's general settings are the header's gear,
  // beside the account chip. The full-screen toggle is always last, so the
  // right edge reads the same on every tab.
  //
  // Layout adapts to the width available, one pill at a time: every pill
  // starts unpacked — full segments, each carrying its option name — and as
  // the row runs out of room they collapse into the small cycling toggle
  // RIGHT to LEFT (the rightmost first, the Filters button last), so the leftmost pills
  // keep their names as long as they fit. The row stays in the same spread
  // arrangement throughout — Filters pinned left, the tab's pills and the gear
  // pinned right — so nothing jumps sideways as tabs switch. Only when even
  // the all-compact row can't fit does the band fall back to the full
  // segmented pills, centred and wrapping. One hidden copy of the row per
  // packing level is measured against the band to decide.
  import { onMount } from "svelte";
  import { privacyOfHolon } from "@holons/core/privacy";
  import { getHolosphere } from "$lib/holosphere";
  import { isLoggedIn, loginOpen } from "$lib/auth";
  import LensPrivacy from "$lib/components/LensPrivacy.svelte";
  import {
    activeTab,
    holonId,
    viewSettings,
    TABS,
    extensionOf,
    tabLabel,
    type TabId,
    taskViewMode,
    taskSort,
    showCompleted,
    showHolograms,
    HOLOGRAM_TABS,
    scope,
    libraryViewMode,
    libraryCalendarMode,
    rolesViewMode,
    stockViewMode,
    offersViewMode,
    calendarMode,
    chooseCount,
    openChoose,
  } from "$lib/stores";
  import {
    setTaskView,
    setLibraryView,
    setRolesView,
    setStockView,
    setOffersView,
    setCalendarView,
    setLibraryCalendarView,
    type TaskViewMode,
    type LibraryViewMode,
    type RolesViewMode,
    type StockViewMode,
    type OffersViewMode,
    type CalendarMode,
  } from "$lib/config";
  import { LAYOUT_SEGMENTS } from "$lib/pills";
  import type { IconName } from "$lib/icons";
  import { t, lang, type MessageKey, type Translator } from "$lib/i18n";
  import PillSwitch from "./PillSwitch.svelte";
  import FilterSheet from "./FilterSheet.svelte";
  import Icon from "./Icon.svelte";
  import { boardFullscreen, toggleFullscreen } from "$lib/fullscreen";

  // Module consts carry catalog keys only; `ownPillsFor` resolves them with
  // the reactive translator so a language switch re-labels every pill live.

  type Segment = { id: string; icon: IconName; labelKey: MessageKey };

  // ── Tasks: compact list / post-it wall / graph. Whether partners' tasks
  // come along, done ones too, and their order are filters — see
  // FilterSheet. One card at a time is the Choose deck, not a layout (its
  // pill sits beside Filters).
  const TASK_MODES: (Segment & { id: TaskViewMode })[] = [
    { id: "list", ...LAYOUT_SEGMENTS.list },
    { id: "cards", ...LAYOUT_SEGMENTS.wall },
    { id: "graph", ...LAYOUT_SEGMENTS.graph },
  ];

  // ── Library: compact list / icon card grid (wall) / the booking calendar
  // (when each thing is out).
  const LIBRARY_MODES: (Segment & { id: LibraryViewMode })[] = [
    { id: "list", ...LAYOUT_SEGMENTS.list },
    { id: "cards", ...LAYOUT_SEGMENTS.wall },
    { id: "calendar", ...LAYOUT_SEGMENTS.calendar },
  ];

  // ── Roles: compact rows / today cards (wall) / week grid.
  const ROLES_MODES: (Segment & { id: RolesViewMode })[] = [
    { id: "list", ...LAYOUT_SEGMENTS.list },
    { id: "cards", ...LAYOUT_SEGMENTS.wall },
    { id: "week", ...LAYOUT_SEGMENTS.week },
  ];

  // ── Stock: the shelf (what is on hand) / the reorder (what to buy) / the
  // moves (what the federation could shift). The Show federated switch
  // decides whether partner shelves come along.
  const STOCK_MODES: (Segment & { id: StockViewMode })[] = [
    { id: "shelf", icon: "shelf", labelKey: "pills.shelf" },
    { id: "reorder", icon: "cart", labelKey: "pills.reorder" },
    { id: "moves", icon: "swap", labelKey: "pills.moves" },
  ];

  // ── Needs & Offers: demand (the needs, first — the board is demand-driven)
  // / matches (who could serve whom) / supply (what is on the table). The
  // scale sits inside the board.
  const OFFERS_MODES: (Segment & { id: OffersViewMode })[] = [
    { id: "demand", icon: "target", labelKey: "pills.demand" },
    { id: "matches", icon: "swap", labelKey: "pills.matches" },
    { id: "supply", icon: "tray", labelKey: "pills.supply" },
  ];

  // ── Calendar: day / week / month / year window. Icons keep the compact
  // cycling toggle legible once names drop.
  const CAL_MODES: (Segment & { id: CalendarMode })[] = [
    { id: "day", icon: "day", labelKey: "pills.day" },
    { id: "week", icon: "rows", labelKey: "pills.week" },
    { id: "month", icon: "grid", labelKey: "pills.month" },
    { id: "year", icon: "moon", labelKey: "pills.year" },
    { id: "orbits", icon: "orbit", labelKey: "pills.orbits" },
  ];
  // The booking calendar answers "when is this thing gone?" — orbits of
  // recurring quests have nothing to say there.
  const LIB_CAL_MODES = CAL_MODES.filter((m) => m.id !== "orbits");

  /** Resolve a keyed segment list into PillSwitch options. */
  function resolve(tr: Translator, segs: readonly Segment[]) {
    return segs.map(({ id, icon, labelKey }) => ({
      id,
      icon,
      label: tr(labelKey),
    }));
  }

  function pickTaskMode(m: string) {
    taskViewMode.set(m as TaskViewMode);
    setTaskView(m as TaskViewMode);
  }
  function pickLibraryMode(m: string) {
    libraryViewMode.set(m as LibraryViewMode);
    setLibraryView(m as LibraryViewMode);
  }
  function pickRolesMode(m: string) {
    rolesViewMode.set(m as RolesViewMode);
    setRolesView(m as RolesViewMode);
  }
  function pickStockMode(m: string) {
    stockViewMode.set(m as StockViewMode);
    setStockView(m as StockViewMode);
  }
  function pickOffersMode(m: string) {
    offersViewMode.set(m as OffersViewMode);
    setOffersView(m as OffersViewMode);
  }
  // Only the choice itself lives here; CalendarView reacts to the store for
  // its offset-reset / focus side effects.
  function pickCalendarMode(m: string) {
    calendarMode.set(m as CalendarMode);
    setCalendarView(m as CalendarMode);
  }
  // The Library's booking calendar keeps its own window (month by default),
  // so switching it never disturbs the Calendar tab.
  function pickLibraryCalendarMode(m: string) {
    libraryCalendarMode.set(m as CalendarMode);
    setLibraryCalendarView(m as CalendarMode);
  }

  // The active tab's own pills, as data, so the visible row and the hidden
  // measuring row render from the same list.
  interface OwnPill {
    key: string;
    options: { id: string; label: string; icon?: IconName }[];
    value: string;
    onChange: (id: string) => void;
    icon: "eye";
    title: string;
    label: string;
    showText?: boolean;
  }
  function ownPillsFor(
    tr: Translator,
    tab: string,
    taskMode: string,
    libMode: string,
    libCalMode: string,
    rolesMode: string,
    stockMode: string,
    offersMode: string,
    calMode: string,
  ): OwnPill[] {
    if (tab === "tasks")
      return [
        {
          key: "layout",
          options: resolve(tr, TASK_MODES),
          value: taskMode,
          onChange: pickTaskMode,
          icon: "eye",
          title: tr("pills.view"),
          label: tr("pills.tasksLayout"),
        },
      ];
    if (tab === "library")
      return [
        {
          key: "layout",
          options: resolve(tr, LIBRARY_MODES),
          value: libMode,
          onChange: pickLibraryMode,
          icon: "eye",
          title: tr("pills.view"),
          label: tr("pills.libraryLayout"),
        },
        // On the booking calendar the day/week/month pill comes along — it is
        // the same CalendarView, over its own (library) window.
        ...(libMode === "calendar"
          ? [
              {
                key: "window",
                options: resolve(tr, LIB_CAL_MODES),
                value: libCalMode,
                onChange: pickLibraryCalendarMode,
                icon: "eye" as const,
                title: tr("pills.view"),
                label: tr("pills.calendarView"),
              },
            ]
          : []),
      ];
    if (tab === "roles")
      return [
        {
          key: "layout",
          options: resolve(tr, ROLES_MODES),
          value: rolesMode,
          onChange: pickRolesMode,
          icon: "eye",
          title: tr("pills.view"),
          label: tr("pills.rolesLayout"),
        },
      ];
    // Flows: its views are tabs across the board itself (FlowsView).
    if (tab === "stock")
      return [
        {
          key: "layout",
          options: resolve(tr, STOCK_MODES),
          value: stockMode,
          onChange: pickStockMode,
          icon: "eye",
          title: tr("pills.view"),
          label: tr("pills.stockLayout"),
        },
      ];
    if (tab === "offers")
      return [
        {
          key: "layout",
          options: resolve(tr, OFFERS_MODES),
          value: offersMode,
          onChange: pickOffersMode,
          icon: "eye",
          title: tr("pills.view"),
          label: tr("pills.offersLayout"),
        },
      ];
    if (tab === "calendar")
      return [
        {
          key: "layout",
          options: resolve(tr, CAL_MODES),
          value: calMode,
          onChange: pickCalendarMode,
          icon: "eye",
          title: tr("pills.view"),
          label: tr("pills.calendarView"),
          showText: true,
        },
      ];
    return []; // checklists: the Filters button alone
  }
  $: ownPills = ownPillsFor(
    $t,
    $activeTab,
    $taskViewMode,
    $libraryViewMode,
    $libraryCalendarMode,
    $rolesViewMode,
    $stockViewMode,
    $offersViewMode,
    $calendarMode,
  );

  // Status and Shifts have no layout pill of their own.

  // The Filters button counts the choices that differ from the defaults
  // (Federated off, Holograms on; on Tasks, Done off and the Loved order),
  // so a narrowed or reordered board is never a surprise.
  let filtersOpen = false;
  $: filterCount =
    ($scope === "networked" ? 1 : 0) +
    (!$showHolograms && HOLOGRAM_TABS.includes($activeTab) ? 1 : 0) +
    ($activeTab === "tasks"
      ? ($showCompleted ? 1 : 0) + ($taskSort !== "loved" ? 1 : 0)
      : 0);
  $: filtersLabel = $t("filters.title");
  // The Choose pill: on Tasks, while the deck has a card to deal. It packs
  // with Filters (its word drops, the count stays).
  $: choose = $activeTab === "tasks" && $chooseCount > 0;
  $: filtersAria =
    filterCount > 0
      ? $t("filters.aria", { n: filterCount })
      : $t("filters.title");
  // The gear: the view's OWN settings, only while it offers them. The
  // holon's general settings are not here — they sit beside the account
  // chip in the header (TabBar), with their own gear; this one wears the
  // sliders so the two never read as the same door.
  $: gear = $viewSettings;
  $: fsLabel = $t(
    $boardFullscreen ? "pills.exitFullscreen" : "pills.fullscreen",
  );

  // The lock beside the gear: who can read the board on screen. Shown on
  // every tab whose board is one lens that can be sealed (quests, library,
  // checklists, roles, stock); its state is the vault flag anyone can see
  // (@holons/core/privacy), refreshed when any surface changes a lock.
  const LENS_OF_TAB: Partial<Record<TabId, string>> = {
    tasks: "quests",
    calendar: "quests",
    library: "library",
    checklists: "checklists",
    roles: "roles",
    stock: "stock",
  };
  $: lens = LENS_OF_TAB[$activeTab] ?? null;
  // Named after the tab on screen (Calendar and Tasks share the quests lens).
  $: lensLabel =
    tabLabel(
      TABS.find((x) => x.id === $activeTab),
      $t,
      $lang,
    ) || $t("tabs.tasks");
  let locked = false;
  let privacyOpen = false;
  $: void readLock($holonId, lens);
  async function readLock(holon: string | null, l: string | null) {
    if (!holon || !l) {
      locked = false;
      return;
    }
    try {
      const flags = await privacyOfHolon(await getHolosphere(), holon);
      if (holon === $holonId && l === lens) locked = !!flags[l]?.locked;
    } catch {
      locked = false;
    }
  }
  function openPrivacy() {
    if (!$isLoggedIn) {
      loginOpen.set(true);
      return;
    }
    privacyOpen = true;
  }
  onMount(() => {
    const onChange = () => void readLock($holonId, lens);
    window.addEventListener("kiosk:privacy-changed", onChange);
    return () => window.removeEventListener("kiosk:privacy-changed", onChange);
  });

  // How many pills, counting from the RIGHT, collapse into the cycling
  // toggle. Level 0 is everything unpacked, level `total` everything
  // compact; the first level whose hidden copy fits the band wins, so pills
  // give up their names right-to-left and the Filters button packs last. -1
  // means even all-compact overflows → the wrapped fallback. Before the
  // widths are known, assume all-compact (the common case — no flash of a
  // row that's about to collapse). The gear never packs: it is already as
  // small as it gets, and it is measured with every level.
  let bandWidth = 0;
  let levelWidths: number[] = [];
  $: total = ownPills.length + 1; // the tab's own pills + Filters
  $: levels = Array.from({ length: total + 1 }, (_, k) => k);
  $: packCount = pickLevel(bandWidth, levelWidths, total);
  function pickLevel(band: number, widths: number[], all: number): number {
    if (!band || !widths[all]) return all;
    for (let k = 0; k <= all; k++)
      if ((widths[k] || Infinity) <= band) return k;
    return -1;
  }
  $: oneRow = packCount >= 0;
  // Which pill packs at the current level: the combined row is
  // [Filters, ...ownPills], so own pill i packs once i >= ownPills.length - k,
  // and Filters (leftmost) only at k === total.
  const ownPacked = (i: number, k: number, count: number) => i >= count - k;
</script>

<!-- A screen from outside the repository keeps its own controls: the band's
     Filters (people, tags, sort — the kiosk's own lenses) says nothing about
     it, so it steps aside while the band keeps its place. -->
<div
  class="gpills"
  class:foreign={extensionOf($activeTab) !== null}
  bind:clientWidth={bandWidth}
>
  {#if oneRow}
    <div class="row spread">
      <button
        type="button"
        class="filters"
        class:compact={packCount >= total}
        class:expanded={packCount < total}
        class:on={filterCount > 0}
        aria-haspopup="dialog"
        aria-label={filtersAria}
        title={filtersLabel}
        on:click={() => (filtersOpen = true)}
      >
        <Icon name="filter" class="picon" />
        <span class="txt">{filtersLabel}</span>
        {#if filterCount > 0}<span class="count">{filterCount}</span>{/if}
      </button>
      {#if choose}
        <button
          type="button"
          class="filters choose"
          class:compact={packCount >= total}
          class:expanded={packCount < total}
          aria-haspopup="dialog"
          aria-label={$t("choose.openAria")}
          title={$t("choose.openAria")}
          on:click={openChoose}
        >
          <Icon name="card" class="picon" />
          <span class="txt">{$t("choose.open")}</span>
          <span class="count">{$chooseCount}</span>
        </button>
      {/if}
      <div class="own">
        {#each ownPills as p, i (p.key)}
          {@const packed = ownPacked(i, packCount, ownPills.length)}
          <PillSwitch
            compact={packed}
            expanded={!packed}
            options={p.options}
            value={p.value}
            onChange={p.onChange}
            icon={p.icon}
            title={p.title}
            label={p.label}
            showText={packed ? (p.showText ?? false) : true}
          />
        {/each}
        {#if lens && $holonId}
          <button
            type="button"
            class="gear lock"
            class:on={locked}
            aria-pressed={locked}
            on:click={openPrivacy}
            aria-label={$t("privacy.who", { lens: lensLabel })}
            title={$t(locked ? "audience.locked" : "audience.open")}
          >
            <Icon name={locked ? "lock" : "unlock"} />
          </button>
        {/if}
        {#if gear}
          <button
            type="button"
            class="gear"
            on:click={gear.open}
            aria-label={$t(gear.labelKey)}
            title={$t(gear.labelKey)}
          >
            <Icon name="sliders" />
          </button>
        {/if}
        <button
          type="button"
          class="gear fs"
          on:click={toggleFullscreen}
          aria-label={fsLabel}
          title={fsLabel}
        >
          <Icon name="expand" />
        </button>
      </div>
    </div>
  {:else}
    <div class="row centered">
      <button
        type="button"
        class="filters"
        class:on={filterCount > 0}
        aria-haspopup="dialog"
        aria-label={filtersAria}
        title={filtersLabel}
        on:click={() => (filtersOpen = true)}
      >
        <Icon name="filter" class="picon" />
        <span class="txt">{filtersLabel}</span>
        {#if filterCount > 0}<span class="count">{filterCount}</span>{/if}
      </button>
      {#if choose}
        <button
          type="button"
          class="filters choose"
          aria-haspopup="dialog"
          aria-label={$t("choose.openAria")}
          title={$t("choose.openAria")}
          on:click={openChoose}
        >
          <Icon name="card" class="picon" />
          <span class="txt">{$t("choose.open")}</span>
          <span class="count">{$chooseCount}</span>
        </button>
      {/if}
      {#each ownPills as p (p.key)}
        <PillSwitch
          options={p.options}
          value={p.value}
          onChange={p.onChange}
          icon={p.icon}
          title={p.title}
          label={p.label}
          showText={p.showText ?? false}
        />
      {/each}
      {#if lens && $holonId}
        <button
          type="button"
          class="gear lock"
          class:on={locked}
          aria-pressed={locked}
          on:click={openPrivacy}
          aria-label={$t("privacy.who", { lens: lensLabel })}
          title={$t(locked ? "audience.locked" : "audience.open")}
        >
          <Icon name={locked ? "lock" : "unlock"} />
        </button>
      {/if}
      {#if gear}
        <button
          type="button"
          class="gear"
          on:click={gear.open}
          aria-label={$t(gear.labelKey)}
          title={$t(gear.labelKey)}
        >
          <Icon name="sliders" />
        </button>
      {/if}
      <button
        type="button"
        class="gear fs"
        on:click={toggleFullscreen}
        aria-label={fsLabel}
        title={fsLabel}
      >
        <Icon name="expand" />
      </button>
    </div>
  {/if}

  <!-- Invisible copies, one per packing level (level k = the k rightmost
       pills compact), measured to pick the level above. -->
  {#each levels as k (k)}
    <div
      class="measure"
      aria-hidden="true"
      inert
      bind:clientWidth={levelWidths[k]}
    >
      <span
        class="filters"
        class:compact={k >= total}
        class:expanded={k < total}
        ><Icon name="filter" class="picon" /><span class="txt"
          >{filtersLabel}</span
        >{#if filterCount > 0}<span class="count">{filterCount}</span
          >{/if}</span
      >
      {#if choose}<span
          class="filters choose"
          class:compact={k >= total}
          class:expanded={k < total}
          ><Icon name="card" class="picon" /><span class="txt"
            >{$t("choose.open")}</span
          ><span class="count">{$chooseCount}</span></span
        >{/if}
      {#each ownPills as p, i (p.key)}
        {@const packed = ownPacked(i, k, ownPills.length)}
        <PillSwitch
          compact={packed}
          expanded={!packed}
          options={p.options}
          value={p.value}
          onChange={p.onChange}
          icon={p.icon}
          title={p.title}
          label={p.label}
          showText={packed ? (p.showText ?? false) : true}
        />
      {/each}
      {#if lens && $holonId}<span class="gear"><Icon name="lock" /></span>{/if}
      {#if gear}<span class="gear"><Icon name="sliders" /></span>{/if}
      <span class="gear"><Icon name="expand" /></span>
    </div>
  {/each}
</div>

{#if filtersOpen}
  <FilterSheet on:close={() => (filtersOpen = false)} />
{/if}

{#if privacyOpen && lens && $holonId}
  <LensPrivacy
    holonId={$holonId}
    {lens}
    label={lensLabel}
    on:close={() => (privacyOpen = false)}
  />
{/if}

<style>
  /* The inner row owns the padding; overflow clips the invisible measuring
     copies. */
  .gpills {
    position: relative;
    flex: 0 0 auto;
    overflow: hidden;
  }
  .row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.6rem;
    padding: 0.9rem 1.4rem 0.2rem;
  }
  /* One compact row: Show pinned left, the tab's own pills and the gear
     pinned right, so neither jumps sideways as tab switches change how
     many segments render. */
  .row.spread {
    justify-content: space-between;
  }
  .own {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin-left: auto;
  }
  /* Fallback when even the toggles outgrow one row: full pills, centred,
     wrapping to as many rows as they need. */
  .row.centered {
    justify-content: center;
  }
  /* The active tab's settings: a round paper disc the height of a pill,
     the same quiet look as the cycling toggle. */
  .gear {
    display: inline-grid;
    place-items: center;
    width: calc(2.5rem + 8px);
    height: calc(2.5rem + 8px);
    border-radius: 50%;
    background: var(--paper);
    color: var(--ink-soft);
    font-size: 1.2rem;
    touch-action: manipulation;
    transition:
      background 0.2s ease,
      transform 0.1s ease;
  }
  .gear {
    position: relative;
  }
  .gear:active {
    transform: scale(0.92);
    background: var(--paper-deep);
  }
  .gpills.foreign .filters {
    visibility: hidden;
  }
  /* Choose: the Filters pill's shape in teal, a door rather than a setting. */
  .filters.choose {
    background: var(--teal);
    color: var(--on-teal);
  }
  .filters.choose .count {
    background: color-mix(in srgb, var(--on-teal) 22%, transparent);
  }
  /* The Filters button: a paper pill like the segmented pills, the word
     dropping on small screens or when the band packs; teal and counted
     while any filter differs from the defaults. */
  .filters {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    height: calc(2.5rem + 8px);
    min-width: calc(2.5rem + 8px);
    justify-content: center;
    padding: 0 0.85rem;
    border-radius: 999px;
    background: var(--paper);
    color: var(--ink);
    touch-action: manipulation;
    transition:
      background 0.2s ease,
      transform 0.1s ease;
  }
  .filters:active {
    transform: scale(0.95);
  }
  .filters.on {
    color: var(--teal-ink);
  }
  .filters :global(.picon) {
    width: 1.1rem;
    height: 1.1rem;
  }
  .filters .txt {
    font-size: 0.86rem;
    font-weight: 700;
  }
  .filters .count {
    display: inline-grid;
    place-items: center;
    min-width: 1.3rem;
    height: 1.3rem;
    padding: 0 0.3rem;
    border-radius: 999px;
    background: var(--teal-deep);
    color: var(--on-teal);
    font-size: 0.75rem;
    font-weight: 800;
  }
  @media (max-width: 560px) {
    .filters .txt {
      display: none;
    }
  }
  .filters.compact .txt {
    display: none;
  }
  .filters.expanded .txt {
    display: inline;
  }
  .gear.lock.on {
    background: var(--teal-deep);
    color: var(--on-teal);
  }
  /* The measuring copy: laid out at natural single-row width (same gap and
     side padding as the real row — clientWidth includes the padding), but
     invisible and inert. */
  .measure {
    position: absolute;
    visibility: hidden;
    pointer-events: none;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0 1.4rem;
    width: max-content;
  }
  @media (max-width: 560px) {
    .row {
      gap: 0.4rem;
      padding: 0.5rem 0.7rem 0.1rem;
    }
    .own {
      gap: 0.4rem;
    }
    .measure {
      gap: 0.4rem;
      padding: 0 0.7rem;
    }
  }
</style>
