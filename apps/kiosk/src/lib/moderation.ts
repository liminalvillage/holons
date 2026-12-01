// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The signed-in person's block list and hidden cards, kept fed for every
// board. What a block or a report MEANS is core's (`@holons/core/moderation`):
// this module only binds the person's list to the screen.
//
// The list lives in the person's own holon (lens `moderation`) and is also
// kept on this device, so a block takes effect the moment it is tapped —
// before the relay echoes it, and even where the device key's write to a
// personal holon does not count for other readers. The two copies are folded
// with core's `mergeEntries` (the newest change per entry wins).

import { get, writable } from "svelte/store";
import {
  authorsOf,
  blockPerson,
  buildBlockEntry,
  buildHideEntry,
  getModerationEntries,
  mergeEntries,
  refOf,
  reportContent,
  unblockPerson,
  type ItemRef,
  type ModerationEntry,
  type ReportReason,
} from "@holons/core/moderation";
import { getHolosphere } from "./holosphere";
import { moderationEntries } from "./stores";

export { moderation, moderationEntries } from "./stores";

/** TODO-confirm: support address — the one place the kiosk names it. */
export const SUPPORT_EMAIL = "support@holons.io";

const CACHE_PREFIX = "kiosk.moderation.";

function readCache(person: string): ModerationEntry[] {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + person);
    return raw ? mergeEntries(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function writeCache(person: string, entries: ModerationEntry[]): void {
  try {
    localStorage.setItem(CACHE_PREFIX + person, JSON.stringify(entries));
  } catch {
    /* private window / storage full: the relay copy still holds it */
  }
}

let bound = "";

function apply(person: string, ...lists: unknown[]): void {
  if (person !== bound) return;
  const merged = mergeEntries(get(moderationEntries), ...lists);
  moderationEntries.set(merged);
  writeCache(person, merged);
}

/** Follow `person`'s list (their id = their own holon), or nothing when signed out. Idempotent. */
export function bindModeration(person: string | null): void {
  const id = person ?? "";
  if (id === bound) return;
  bound = id;
  moderationEntries.set([]);
  if (!id) return;
  moderationEntries.set(readCache(id));
  getHolosphere()
    .then((hs) => getModerationEntries(hs, id))
    .then((remote) => apply(id, remote))
    .catch(() => {
      /* offline: the device copy stands */
    });
}

/**
 * Block `person` for the signed-in person. The boards drop them at once (the
 * device copy); the returned promise settles when the person's own holon has
 * the entry too.
 */
export async function block(
  me: string,
  person: string | number,
  name?: string,
): Promise<void> {
  apply(me, [buildBlockEntry(person, { name })]);
  const hs = await getHolosphere();
  const entry = await blockPerson(hs, me, person, { name });
  apply(me, [entry]);
}

/** Unblock `person`. */
export async function unblock(me: string, person: string): Promise<void> {
  const hs = await getHolosphere();
  const entry = await unblockPerson(hs, me, person);
  if (entry) apply(me, [entry]);
}

export interface ReportDraft {
  record: unknown;
  /** The holon on screen and the lens the record was read from. */
  holon: string;
  lens: string;
  reason: ReportReason;
  note?: string;
  title?: string;
  author?: string | number | null;
  authorName?: string;
  reporter: string;
  reporterName?: string;
}

/** The card's own address, or null when it has none yet (a draft). */
export function addressOf(
  record: unknown,
  holon: string,
  lens: string,
): ItemRef | null {
  return refOf(record, { holon, lens });
}

/**
 * File a report in the card's own holon and hide the card for the reporter.
 * The card leaves the reporter's boards at once (the device copy); the
 * returned promise settles when the report has been written.
 */
export async function report(d: ReportDraft): Promise<void> {
  const target = addressOf(d.record, d.holon, d.lens);
  if (!target) throw new Error("This card has not been saved yet.");
  apply(d.reporter, [buildHideEntry(target, { title: d.title })]);
  const hs = await getHolosphere();
  const { hidden } = await reportContent(
    hs,
    {
      target,
      reason: d.reason,
      note: d.note,
      title: d.title,
      author: d.author,
      authorName: d.authorName,
      reporter: d.reporter,
      reporterName: d.reporterName,
    },
    { reporterHolon: d.reporter },
  );
  if (hidden) apply(d.reporter, [hidden]);
}

// ── The sheet ──────────────────────────────────────────────────────────────
// One sheet (ModerationSheet.svelte, mounted once by the layout) asks what is
// wrong with a card, or confirms a block. Any surface opens it through these.

/** A card to report: the record as read, where it was read, and how to name it. */
export interface ReportRequest {
  record: unknown;
  holon: string;
  lens: string;
  title?: string;
  author?: string | null;
  authorName?: string;
}

export type ModerationRequest =
  | ({ kind: "report" } & ReportRequest)
  | { kind: "block"; person: string; name?: string }
  | null;

export const moderationRequest = writable<ModerationRequest>(null);

/** Ask what is wrong with a card. */
export function askReport(req: ReportRequest): void {
  moderationRequest.set({ kind: "report", ...req });
}

/** Confirm blocking a person. */
export function askBlock(person: string | number, name?: string): void {
  moderationRequest.set({ kind: "block", person: String(person), name });
}

/** The first person a record names as its author, or null. */
export function authorOf(record: unknown): string | null {
  return authorsOf(record)[0] ?? null;
}
