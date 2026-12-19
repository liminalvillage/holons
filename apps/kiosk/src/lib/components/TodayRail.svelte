<script lang="ts" context="module">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  import type { DropSlot } from "$lib/schedule";

  /** Where a drag over the rail would land: the day it shows, and the slot. */
  export type RailDrop = { day: string; min: DropSlot };

  /**
   * Where on the rail a point lands: the day the rail shows, at minutes past
   * midnight (to the quarter hour) over the hour timeline, or `"allDay"` over
   * the header and all-day strip; null off the rail. Read from the rail's own
   * data attributes, so a drag that starts elsewhere (the Tasks wall) needs
   * no knowledge of its geometry.
   */
  export function railDropAt(x: number, y: number): RailDrop | null {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const rail = el?.closest<HTMLElement>("[data-today-rail]");
    const day = rail?.dataset.day;
    if (!rail || !day) return null;
    if (el?.closest("[data-step]")) return null; // ‹ › turn the day instead
    const hours = el?.closest<HTMLElement>("[data-today-hours]");
    if (!hours) return { day, min: "allDay" };
    const startMin = Number(hours.dataset.startMin);
    const endMin = Number(hours.dataset.endMin);
    const hourPx = Number(hours.dataset.hourPx);
    const rect = hours.getBoundingClientRect();
    const raw = startMin + ((y - rect.top) / hourPx) * 60;
    const min = Math.floor(raw / 15) * 15;
    return { day, min: Math.min(endMin - 15, Math.max(startMin, min)) };
  }
</script>

<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import { events, now, openQuest, questById } from "$lib/stores";
  import { isLoggedIn, loginOpen } from "$lib/auth";
  import { t, locale, type MessageKey } from "$lib/i18n";
  import { noteColor, type CalendarEvent } from "$lib/data";
  import { createEdgeScroll } from "$lib/edgescroll";
  import {
    dropTiming,
    isoDay,
    localDateTime,
    resizeTiming,
    sameTiming,
    writeQuest,
  } from "$lib/schedule";
  import type { Quest } from "@holons/core/tasks";

  /**
   * Where a drag from outside (the Tasks wall) is over the rail right now,
   * from {@link railDropAt}, so the rail can show where the card will land;
   * null while nothing is dragged here.
   */
  export let drop: RailDrop | null = null;
  /** True while a card is being dragged anywhere — the rail invites it. */
  export let dragging = false;

  const START_HOUR = 6;
  const END_HOUR = 24;
  const START_MIN = START_HOUR * 60;
  const END_MIN = END_HOUR * 60;
  const HOUR_PX = 44;
  const HOLD_MS = 280;
  const SLOP_PX = 8;
  /** How long a dragged card hovers on ‹ or › before the rail turns a day. */
  const FLIP_MS = 600;

  let scrollEl: HTMLElement;

  function minutesOf(d: Date): number {
    return d.getHours() * 60 + d.getMinutes();
  }
  function yFor(min: number): number {
    return ((min - START_MIN) / 60) * HOUR_PX;
  }
  function clock(min: number): string {
    const d = new Date(2000, 0, 1, Math.floor(min / 60), min % 60);
    return d.toLocaleTimeString($locale, {
      hour: "numeric",
      minute: "2-digit",
    });
  }

  // ── Which day: today, or a step either way with ‹ and › ────────────────--
  let offset = 0;
  // Keyed on the day, not on `$now` (which ticks every second), so the day
  // labels recompute only when the day or the offset changes.
  $: todayKey = isoDay($now);
  $: dayStart = shiftDay(todayKey, offset);
  $: dayFrom = dayStart.getTime();
  $: dayTo = new Date(
    dayStart.getFullYear(),
    dayStart.getMonth(),
    dayStart.getDate() + 1,
  ).getTime();
  $: dayIso = isoDay(dayStart);
  $: isToday = offset === 0;
  $: title = isToday
    ? $t("today.title")
    : dayStart.toLocaleDateString($locale, { weekday: "long" });

  function shiftDay(day: string, by: number): Date {
    const d = localDateTime(day, 0, 0);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + by);
  }

  function step(dir: -1 | 1) {
    offset += dir;
  }

  /** Whether an event touches the shown day (an all-day range counts each day). */
  function onDay(ev: CalendarEvent, from: number, to: number): boolean {
    const s = ev.date.getTime();
    // An all-day end is the last day at midnight, inclusive.
    const e = ev.end ? ev.end.getTime() : s;
    return s < to && e >= from;
  }

  $: shown = $events.filter((ev) => onDay(ev, dayFrom, dayTo));
  $: allDay = shown.filter((ev) => ev.allDay || ev.multiDay);

  type Block = {
    ev: CalendarEvent;
    top: number;
    h: number;
    col: number;
    cols: number;
    /** Length in minutes as stored (what a resize starts from). */
    dur: number;
  };
  // Timed cards as blocks; overlapping ones share the width in columns.
  $: blocks = layout(
    shown.filter((ev) => !ev.allDay && !ev.multiDay),
    dayFrom,
  );
  function layout(list: CalendarEvent[], from: number): Block[] {
    const items = list
      .map((ev) => {
        const dur = ev.end
          ? Math.max(15, (ev.end.getTime() - ev.date.getTime()) / 60000)
          : 30;
        const s = Math.max(
          START_MIN,
          ev.date.getTime() < from ? 0 : minutesOf(ev.date),
        );
        const e = Math.min(END_MIN, Math.max(s + 15, s + dur));
        return { ev, s, e, dur };
      })
      .sort((a, b) => a.s - b.s || b.e - a.e);
    const out: Block[] = [];
    let group: (Block & { e: number })[] = [];
    let groupEnd = -1;
    const flush = () => {
      const cols = Math.max(1, ...group.map((b) => b.col + 1));
      for (const b of group) out.push({ ...b, cols });
      group = [];
    };
    for (const it of items) {
      if (it.s >= groupEnd && group.length) flush();
      const taken = new Set(group.filter((b) => b.e > it.s).map((b) => b.col));
      let col = 0;
      while (taken.has(col)) col++;
      group.push({
        ev: it.ev,
        top: yFor(it.s),
        // Tall enough for its time and a line of title, however short.
        h: Math.max(32, yFor(it.e) - yFor(it.s) - 2),
        col,
        cols: 1,
        dur: it.dur,
        e: it.e,
      });
      groupEnd = Math.max(groupEnd, it.e);
    }
    if (group.length) flush();
    return out;
  }

  $: nowMin = minutesOf($now);
  const hours = Array.from(
    { length: END_HOUR - START_HOUR },
    (_, i) => (START_HOUR + i) * 60,
  );

  // ── Writes ────────────────────────────────────────────────────────────---
  /** The quest behind a card: for an occurrence, its series' record. */
  function questOf(ev: CalendarEvent): Quest | undefined {
    const id = ev.occurrence?.seriesId ?? ev.id;
    return questById(id);
  }

  async function save(
    ev: CalendarEvent,
    timing: (q: Quest) => Partial<Quest> | null,
    verb: MessageKey,
  ) {
    if (!get(isLoggedIn)) {
      loginOpen.set(true);
      return;
    }
    const q = questOf(ev);
    if (!q) return;
    const next = timing(q);
    if (!next || sameTiming(q, next)) return;
    await writeQuest(q, { ...q, ...next }, verb);
  }

  // ── Gestures on the rail's own cards: move (the body) and resize (the
  // bottom edge). Mouse acts at once; a finger holds still first, so a swipe
  // over the cards still scrolls the hours. ─────────────────────────────---
  type Gesture = {
    kind: "move" | "resize";
    ev: CalendarEvent;
    x0: number;
    y0: number;
    /** Resize: the stored length it started from, and the live one. */
    dur0: number;
    dur: number;
  };
  let pending: Gesture | null = null;
  let active: Gesture | null = null;
  let armed = false;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let lastX = 0;
  let lastY = 0;
  let ownDrop: RailDrop | null = null;
  let justDragged = false;
  let flipTimer: ReturnType<typeof setTimeout> | null = null;
  let flipDir: -1 | 1 | null = null;

  const edgeScroll = createEdgeScroll({
    onScroll: () => {
      if (active?.kind === "move") ownDrop = railDropAt(lastX, lastY);
    },
  });

  function begin(e: PointerEvent, ev: CalendarEvent, kind: Gesture["kind"]) {
    if (ev.external) return; // a subscribed calendar's entry isn't ours
    if (e.button != null && e.button !== 0) return;
    if (kind === "resize") e.stopPropagation(); // not also a move
    const dur0 = Math.round(blocks.find((b) => b.ev.id === ev.id)?.dur ?? 60);
    pending = { kind, ev, x0: e.clientX, y0: e.clientY, dur0, dur: dur0 };
    lastX = e.clientX;
    lastY = e.clientY;
    armed = e.pointerType === "mouse";
    if (!armed)
      holdTimer = setTimeout(() => {
        holdTimer = null;
        const p = pending;
        if (!p || Math.hypot(lastX - p.x0, lastY - p.y0) > SLOP_PX) cancel();
        else armed = true;
      }, HOLD_MS);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("touchmove", onTouch, { passive: false });
  }

  // Once armed, swallow the finger's moves so the browser doesn't take the
  // gesture as a scroll and cancel the pointer (the wall does the same).
  function onTouch(e: TouchEvent) {
    if (armed || active) e.preventDefault();
  }

  function unbind() {
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
    clearFlip();
    armed = false;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("touchmove", onTouch);
    edgeScroll.stop();
  }

  function cancel() {
    unbind();
    pending = null;
    active = null;
    ownDrop = null;
  }

  function clearFlip() {
    if (flipTimer) clearTimeout(flipTimer);
    flipTimer = null;
    flipDir = null;
  }

  /** Hovering a dragged card on ‹ or › turns the rail a day that way. */
  function hoverFlip(x: number, y: number) {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const btn = el?.closest<HTMLElement>("[data-step]");
    const dir = btn ? (Number(btn.dataset.step) as -1 | 1) : null;
    if (dir === flipDir) return;
    clearFlip();
    if (!dir) return;
    flipDir = dir;
    const turn = () => {
      step(dir);
      flipTimer = setTimeout(turn, FLIP_MS);
    };
    flipTimer = setTimeout(turn, FLIP_MS);
  }

  function onMove(e: PointerEvent) {
    lastX = e.clientX;
    lastY = e.clientY;
    if (!active) {
      if (!pending) return;
      const moved = Math.hypot(e.clientX - pending.x0, e.clientY - pending.y0);
      if (!armed) {
        if (moved > SLOP_PX) cancel(); // a swipe: let the hours scroll
        return;
      }
      if (moved < 6) return;
      active = pending;
      pending = null;
    }
    e.preventDefault();
    if (active.kind === "resize") {
      const delta = ((e.clientY - active.y0) / HOUR_PX) * 60;
      const dur = Math.round((active.dur0 + delta) / 15) * 15;
      active = { ...active, dur: Math.max(15, Math.min(24 * 60, dur)) };
    } else {
      ownDrop = railDropAt(e.clientX, e.clientY);
      hoverFlip(e.clientX, e.clientY);
    }
    edgeScroll.move(e.clientX, e.clientY);
  }

  function onUp() {
    const g = active;
    const to = ownDrop;
    cancel();
    if (!g) return;
    justDragged = true; // swallow the click that follows pointerup
    setTimeout(() => (justDragged = false), 0);
    if (g.kind === "resize") {
      if (g.dur !== g.dur0)
        void save(g.ev, (q) => resizeTiming(q, g.dur), "cal.verbResize");
    } else if (to) {
      void save(
        g.ev,
        (q) => dropTiming(q, to.day, to.min, g.ev.occurrence?.when),
        "cal.verbMove",
      );
    }
  }

  // A card dragged in from the wall turns the day on ‹ › the same way.
  function onWallDrag(e: PointerEvent) {
    if (dragging && !active) hoverFlip(e.clientX, e.clientY);
  }
  $: if (!dragging && !active) clearFlip();

  onMount(() => window.addEventListener("pointermove", onWallDrag));
  onDestroy(() => {
    unbind();
    window.removeEventListener("pointermove", onWallDrag);
  });

  $: moving = active?.kind === "move" ? active : null;
  $: resizing = active?.kind === "resize" ? active : null;
  // What the rail highlights: its own card's drop, else the wall's.
  $: target = ownDrop ?? drop;
  $: slotMin = target && typeof target.min === "number" ? target.min : null;
  $: allDayTarget = target?.min === "allDay";

  function open(ev: CalendarEvent) {
    if (justDragged || ev.external) return;
    openQuest(ev.occurrence?.seriesId ?? ev.id, "event", ev.occurrence?.when);
  }
  function onKey(e: KeyboardEvent, ev: CalendarEvent) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open(ev);
    }
  }

  onMount(async () => {
    await tick();
    // Open on the present: an hour of context above the now-line.
    if (scrollEl)
      scrollEl.scrollTop = Math.max(
        0,
        yFor(Math.max(START_MIN, nowMin)) - HOUR_PX,
      );
  });
</script>

<aside
  class="rail"
  class:dragging={dragging || !!moving}
  class:over={target != null}
  data-today-rail
  data-day={dayIso}
  aria-label={title}
>
  <header>
    <button
      type="button"
      class="nav"
      data-step="-1"
      aria-label={$t("cal.previous")}
      title={$t("cal.previous")}
      on:click={() => step(-1)}>‹</button
    >
    <div class="head">
      <span class="title">{title}</span>
      <span class="date"
        >{dayStart.toLocaleDateString($locale, {
          weekday: isToday ? "short" : undefined,
          day: "numeric",
          month: "short",
        })}</span
      >
    </div>
    <button
      type="button"
      class="nav"
      data-step="1"
      aria-label={$t("cal.next")}
      title={$t("cal.next")}
      on:click={() => step(1)}>›</button
    >
  </header>
  {#if !isToday}
    <button type="button" class="back" on:click={() => (offset = 0)}
      >{$t("today.title")}</button
    >
  {/if}

  <div class="allday" class:target={allDayTarget}>
    <span class="lbl">{$t("cal.allDay")}</span>
    {#each allDay as ev (ev.id)}
      <div
        class="chip"
        class:done={ev.completed}
        class:lifted={moving?.ev.id === ev.id}
        class:external={!!ev.external}
        style="background: {ev.color ?? noteColor(ev.category)};"
        role="button"
        tabindex="0"
        title={ev.title}
        on:pointerdown={(e) => begin(e, ev, "move")}
        on:click={() => open(ev)}
        on:keydown={(e) => onKey(e, ev)}
      >
        {ev.title}
      </div>
    {/each}
  </div>

  <div class="scroll" bind:this={scrollEl}>
    <div
      class="hours"
      data-today-hours
      data-start-min={START_MIN}
      data-end-min={END_MIN}
      data-hour-px={HOUR_PX}
      style="height: {yFor(END_MIN)}px;"
    >
      {#each hours as h}
        <div class="hour" style="top: {yFor(h)}px;">
          <span>{clock(h)}</span>
        </div>
      {/each}

      {#each blocks as b (b.ev.id)}
        {@const stretched = resizing?.ev.id === b.ev.id ? resizing : null}
        <div
          class="block"
          class:done={b.ev.completed}
          class:external={!!b.ev.external}
          class:lifted={moving?.ev.id === b.ev.id}
          class:resizing={!!stretched}
          style="top: {b.top}px; height: {stretched
            ? Math.max(18, (stretched.dur / 60) * HOUR_PX - 2)
            : b.h}px; left: calc(2.6rem + (100% - 2.8rem) * {b.col} / {b.cols}); width: calc((100% - 2.8rem) / {b.cols} - 2px); background: {b
            .ev.color ?? noteColor(b.ev.category)};"
          role="button"
          tabindex="0"
          title="{clock(minutesOf(b.ev.date))} · {b.ev.title}"
          on:pointerdown={(e) => begin(e, b.ev, "move")}
          on:click={() => open(b.ev)}
          on:keydown={(e) => onKey(e, b.ev)}
        >
          <span class="t"
            >{clock(minutesOf(b.ev.date))}{#if stretched}
              – {clock((minutesOf(b.ev.date) + stretched.dur) % (24 * 60))}
            {/if}</span
          >
          {b.ev.title}
          {#if !b.ev.external}
            <!-- The bottom edge: drag it to change how long the card lasts. -->
            <!-- svelte-ignore a11y-no-static-element-interactions -->
            <div
              class="grip"
              aria-hidden="true"
              on:pointerdown={(e) => begin(e, b.ev, "resize")}
            ></div>
          {/if}
        </div>
      {/each}

      {#if isToday && nowMin >= START_MIN && nowMin < END_MIN}
        <div class="nowline" style="top: {yFor(nowMin)}px;"></div>
      {/if}

      {#if slotMin != null}
        <div
          class="slot"
          style="top: {yFor(slotMin)}px; height: {HOUR_PX / 2}px;"
        >
          {clock(slotMin)}
        </div>
      {/if}
    </div>
  </div>

  {#if dragging}
    <p class="hint">{$t("today.dropHint")}</p>
  {/if}
</aside>

{#if moving}
  <div
    class="ghost"
    style="left: {lastX}px; top: {lastY}px; background: {moving.ev.color ??
      noteColor(moving.ev.category)};"
    aria-hidden="true"
  >
    {moving.ev.title}
  </div>
{/if}

<style>
  .rail {
    width: 14rem;
    flex: none;
    display: flex;
    flex-direction: column;
    min-height: 0;
    margin: 0.5rem 0.9rem 1.2rem 0;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 14px;
    overflow: hidden;
    transition:
      border-color 0.15s ease,
      box-shadow 0.15s ease;
  }
  .rail.dragging {
    border-color: var(--teal);
    box-shadow: 0 0 0 3px var(--teal-wash);
  }
  .rail.over {
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--teal) 30%, transparent);
  }
  header {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.45rem 0.35rem 0.3rem;
  }
  .head {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1.15;
  }
  .title {
    font-weight: 700;
    color: var(--ink);
    text-transform: capitalize;
  }
  .date {
    font-size: 0.75rem;
    color: var(--muted);
  }
  .nav {
    flex: none;
    width: 2rem;
    height: 2rem;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--ink-soft);
    font-size: 1.3rem;
    line-height: 1;
    cursor: pointer;
  }
  .nav:hover,
  .nav:focus-visible {
    background: var(--teal-wash);
    color: var(--teal-ink);
  }
  .back {
    align-self: center;
    margin: 0 0 0.35rem;
    padding: 0.15rem 0.7rem;
    border: 1px solid var(--teal);
    border-radius: 999px;
    background: transparent;
    color: var(--teal-ink);
    font-size: 0.72rem;
    font-weight: 600;
    cursor: pointer;
  }
  .allday {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding: 0.35rem 0.6rem 0.5rem;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    min-height: 2rem;
  }
  .allday.target {
    background: var(--teal-wash);
  }
  .allday .lbl {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  .chip,
  .block,
  .ghost {
    font-size: 0.75rem;
    line-height: 1.2;
    color: var(--ink);
    border-radius: 6px;
    padding: 0.15rem 0.35rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chip,
  .block {
    cursor: grab;
    touch-action: pan-y;
    user-select: none;
    -webkit-user-select: none;
  }
  .external {
    cursor: default;
  }
  .lifted {
    opacity: 0.35;
  }
  .done {
    text-decoration: line-through;
    opacity: 0.6;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
  .hours {
    position: relative;
  }
  .hour {
    position: absolute;
    left: 0;
    right: 0;
    border-top: 1px solid var(--line);
  }
  .hour span {
    position: absolute;
    left: 0.35rem;
    top: 0.1rem;
    font-size: 0.65rem;
    color: var(--muted);
  }
  .block {
    position: absolute;
    white-space: normal;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  }
  .block.resizing {
    z-index: 2;
    box-shadow: 0 0 0 2px var(--teal);
  }
  .block .t {
    display: block;
    font-size: 0.65rem;
    color: var(--ink-soft);
  }
  .grip {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 8px;
    cursor: ns-resize;
    touch-action: none;
  }
  .grip::after {
    content: "";
    position: absolute;
    left: 50%;
    bottom: 2px;
    width: 1.4rem;
    height: 3px;
    margin-left: -0.7rem;
    border-radius: 2px;
    background: color-mix(in srgb, var(--ink) 30%, transparent);
    opacity: 0;
    transition: opacity 0.15s ease;
  }
  .block:hover .grip::after,
  .block.resizing .grip::after {
    opacity: 1;
  }
  .nowline {
    position: absolute;
    left: 2.4rem;
    right: 0;
    border-top: 2px solid var(--alert);
    pointer-events: none;
  }
  .nowline::before {
    content: "";
    position: absolute;
    left: -4px;
    top: -5px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--alert);
  }
  .slot {
    position: absolute;
    left: 2.6rem;
    right: 0.2rem;
    border: 2px dashed var(--teal);
    background: var(--teal-wash);
    border-radius: 6px;
    font-size: 0.7rem;
    font-weight: 700;
    color: var(--teal-ink);
    padding: 0 0.3rem;
    pointer-events: none;
  }
  .ghost {
    position: fixed;
    z-index: 60;
    max-width: 11rem;
    transform: translate(-50%, -50%);
    pointer-events: none;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.3);
  }
  .hint {
    margin: 0;
    padding: 0.4rem 0.6rem;
    font-size: 0.72rem;
    color: var(--teal-ink);
    background: var(--teal-wash);
    text-align: center;
  }
</style>
