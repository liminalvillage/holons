// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

// Scheduling a card by dropping it somewhere on a day, shared by every board
// that takes such a drop: the Calendar (a day cell, an hour slot, the year
// window) and the Tasks wall's Today rail. One rule for where the card lands,
// one write path for saving it, so the two boards can never disagree.

import { get } from "svelte/store";
import { toStoredInstant, parseInstant } from "@holons/core/datetime";
import { moveOccurrence, shiftSchedule, type Quest } from "@holons/core/tasks";
import { getWriter } from "$lib/holosphere";
import { holonId, showNotice } from "$lib/stores";
import { t, type MessageKey } from "$lib/i18n";
import { sourceRef } from "$lib/data";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** A local Date as its `YYYY-MM-DD` day. */
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** A `YYYY-MM-DD` day at a local wall-clock time. */
export function localDateTime(day: string, h: number, m: number): Date {
  const [y, mo, d] = day.split("-").map(Number);
  return new Date(y, (mo ?? 1) - 1, d ?? 1, h, m);
}

/** A `YYYY-MM-DD` day at `min` minutes past local midnight. */
export function atMinute(day: string, min: number): Date {
  return localDateTime(day, Math.floor(min / 60), min % 60);
}

/**
 * Where on a day a card was dropped: minutes past midnight on an hour slot;
 * `null` on a day cell, which has no clock (the card keeps the time it had);
 * `"allDay"` on an all-day strip, which takes the clock away.
 */
export type DropSlot = number | null | "allDay";

/**
 * The start a card dropped on `day` gets: that day at `min` minutes past
 * midnight when it landed on an hour slot; the bare day on an all-day strip;
 * otherwise the time it already had, or the bare day when it had none.
 */
export function dropWhen(q: Quest, day: string, min: DropSlot): string {
  if (min === "allDay") return day;
  if (min != null)
    return toStoredInstant(atMinute(day, min));
  if (q.when && /T\d\d:/.test(String(q.when))) {
    const old = parseInstant(String(q.when));
    if (old)
      return toStoredInstant(
        localDateTime(day, old.getHours(), old.getMinutes()),
      );
  }
  return day;
}

/**
 * The schedule fields a drop writes. Moving a card shifts its start and core
 * carries the end along (the span keeps its length and its form). Dropping one
 * occurrence of a series moves the series by that much. Null when there is
 * nothing to write.
 */
export function dropTiming(
  q: Quest,
  day: string,
  min: DropSlot,
  occurrenceWhen?: string,
): Partial<Quest> | null {
  const when = dropWhen(q, day, min);
  return occurrenceWhen
    ? moveOccurrence(q, occurrenceWhen, when)
    : shiftSchedule(q, when);
}

/**
 * The end a card's bottom edge was dragged to: `durMin` minutes after its own
 * stored start. For a recurring series that is the series' start, so every
 * occurrence takes the new length. Null when the card has no start.
 */
export function resizeTiming(q: Quest, durMin: number): Partial<Quest> | null {
  const start = parseInstant(String(q.when ?? ""));
  if (!start || Number.isNaN(start.getTime())) return null;
  return { ends: toStoredInstant(new Date(start.getTime() + durMin * 60000)) };
}

/**
 * Whether planned schedule fields leave the card as it is (same instants,
 * whatever spelling the stored value uses), so a gesture that settles back
 * where it started writes nothing.
 */
export function sameTiming(q: Quest, timing: Partial<Quest>): boolean {
  return Object.entries(timing).every(([k, v]) => {
    const was = (q as Record<string, unknown>)[k];
    if (was === v || ((was ?? "") === "" && (v ?? "") === "")) return true;
    if (typeof was !== "string" || typeof v !== "string") return false;
    if (/T\d\d:/.test(was) !== /T\d\d:/.test(v)) return false;
    const a = parseInstant(was)?.getTime();
    const b = parseInstant(v)?.getTime();
    return a != null && !Number.isNaN(a) && a === b;
  });
}

/**
 * Write an edited quest from a board gesture. A federated card's write goes to
 * its owner holon under its source key (writing it locally would fork a stray
 * copy); a hologram is written at its local path, envelope intact, so
 * HoloSphere redirects it AND refreshes the local pointer. UI-only provenance
 * tags are stripped. Any denial or error is shown as an on-screen notice
 * naming `verb` (a wall display has no console).
 */
export async function writeQuest(
  q: Quest,
  updated: Quest,
  verb: MessageKey,
): Promise<void> {
  const onFail = (reason: string | null) => {
    const tr = get(t);
    showNotice(
      tr("cal.actionFailed", {
        verb: tr(verb),
        reason: reason ?? tr("clipboard.writeFailed"),
      }),
    );
  };
  const hid = get(holonId);
  if (!hid) return;
  const isHologramCard = !!(q as { _hologram?: { isHologram?: boolean } })
    ._hologram?.isHologram;
  const ref = isHologramCard
    ? undefined
    : sourceRef(q, String(q.id ?? q.title));
  const writer = await getWriter(ref?.holon ?? hid, (m) => onFail(m));
  const clean: Record<string, unknown> = { ...updated };
  if (ref) clean.id = ref.key;
  delete clean._holon;
  delete clean._federation;
  try {
    await writer.put("quests", clean);
  } catch (err) {
    console.error("[kiosk] quest write failed", err);
    onFail(err instanceof Error ? err.message : null);
  }
}
