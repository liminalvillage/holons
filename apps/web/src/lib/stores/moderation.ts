// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The signed-in person's block list and hidden cards, for every list on the
// web. Every rule — what a block hides, how entries merge, where a report
// goes — is `@holons/core/moderation`'s; this store only holds the person's
// current view and hands their clicks to core.
//
// The list lives in the person's own holon (`homeHolonId`, lens
// `moderation`). A copy is mirrored in this browser's localStorage and
// merged with the relay's read (`mergeEntries`: newest change per entry
// wins), so a block or a report applies the instant it is made, before the
// relay echoes it, and survives a reload while offline. The mirror is
// BEST-EFFORT: storage may be blocked or cleared, and then the relay read is
// all there is.

import { derived, get, readable, writable, type Readable } from "svelte/store";
import type { HoloSphere } from "holosphere";
import {
  EMPTY_MODERATION,
  authorsOf,
  blockPerson,
  blockedPeople,
  buildBlockEntry,
  buildHideEntry,
  filterModerated,
  getModerationEntries,
  isBlocked,
  mergeEntries,
  moderationView,
  normId,
  refOf,
  reportContent,
  unblockPerson,
  withdrawEntry,
  type BlockEntry,
  type ItemRef,
  type ModerationEntry,
  type ModerationView,
  type ReportReason,
} from "@holons/core/moderation";
import { holosphereStore } from "./holosphere";
import { homeHolonId } from "./homeHolonId";
import { nostrPublicKey } from "./nostr";
import { telegramUser } from "./telegram";

const STORAGE_PREFIX = "holons_moderation:";

function readLocal(holon: string): ModerationEntry[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(STORAGE_PREFIX + holon);
    return raw ? mergeEntries(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function writeLocal(holon: string, entries: ModerationEntry[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORAGE_PREFIX + holon, JSON.stringify(entries));
  } catch {
    /* storage blocked or full — the relay copy still holds the list */
  }
}

const entriesStore = writable<ModerationEntry[]>([]);
let bound: { hs: HoloSphere | null; holon: string | null } = {
  hs: null,
  holon: null,
};
let generation = 0;

/** Fold `more` into the current list and mirror it locally. */
function apply(holon: string, ...more: unknown[]): void {
  if (bound.holon !== holon) return;
  const next = mergeEntries(get(entriesStore), ...more);
  entriesStore.set(next);
  writeLocal(holon, next);
}

async function pull(hs: HoloSphere, holon: string, gen: number): Promise<void> {
  const remote = await getModerationEntries(hs, holon);
  if (gen !== generation) return;
  apply(holon, remote);
}

function rebind(hs: HoloSphere | null, holon: string | null): void {
  if (hs === bound.hs && holon === bound.holon) return;
  const holonChanged = holon !== bound.holon;
  bound = { hs, holon };
  const gen = ++generation;
  if (holonChanged) entriesStore.set(holon ? readLocal(holon) : []);
  if (hs && holon) void pull(hs, holon, gen);
}

const binding = derived([holosphereStore, homeHolonId], ([hs, holon]) => ({
  hs,
  holon: holon ? String(holon) : null,
}));

/** Every entry of the signed-in person's list (withdrawn ones included). Loads on first use. */
export const moderationEntries: Readable<ModerationEntry[]> = readable<
  ModerationEntry[]
>([], (set) => {
  const offBind = binding.subscribe(({ hs, holon }) => rebind(hs, holon));
  const offEntries = entriesStore.subscribe(set);
  return () => {
    offBind();
    offEntries();
  };
});

/** What every list filters against. */
export const moderation: Readable<ModerationView> = derived(
  moderationEntries,
  (e) => (e.length ? moderationView(e) : EMPTY_MODERATION),
);

/** The people the signed-in person blocked, newest first. */
export const blockedList: Readable<BlockEntry[]> = derived(
  moderationEntries,
  (e) => blockedPeople(e),
);

/** Every id the signed-in person is known by (home holon, key, Telegram id), normalised. */
export const myIds: Readable<ReadonlySet<string>> = derived(
  [homeHolonId, nostrPublicKey, telegramUser],
  ([home, pub, tg]) =>
    new Set([normId(home), normId(pub), normId(tg?.id)].filter(Boolean)),
);

/** Is this person (id or `{ id }`) the signed-in person? */
export function isMe(
  person: unknown,
  ids: ReadonlySet<string> = get(myIds),
): boolean {
  const id = normId(person);
  return !!id && ids.has(id);
}

/** Did the signed-in person write this record? */
export function isMine(
  record: unknown,
  ids: ReadonlySet<string> = get(myIds),
): boolean {
  return authorsOf(record).some((a) => ids.has(a));
}

/** `filterModerated`, named for the lists that call it. */
export function moderate<T>(
  records: readonly T[],
  view: ModerationView,
  holon: string,
  lens: string,
): T[] {
  return filterModerated(records, view, { holon, lens });
}

/**
 * The same filter for a keyed map (`{ [key]: record }`), the shape most web
 * lists keep: a record without its own `id` is addressed by its key. Returns
 * the same map when nothing changes.
 */
export function moderateMap<T>(
  map: Record<string, T>,
  view: ModerationView,
  holon: string,
  lens: string,
): Record<string, T> {
  if (!view.blocked.size && !view.hidden.size) return map;
  let out: Record<string, T> | null = null;
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const rec = map[k];
    const addressed =
      rec && typeof rec === "object" && (rec as { id?: unknown }).id == null
        ? ({ ...rec, id: k } as T)
        : rec;
    const [kept] = filterModerated([addressed], view, { holon, lens });
    const same = kept === addressed;
    if (same && out === null) continue;
    if (out === null)
      out = Object.fromEntries(keys.slice(0, i).map((p) => [p, map[p]]));
    if (kept !== undefined) out[k] = same ? rec : kept;
  }
  return out ?? map;
}

/** `isBlocked` against the current view. */
export function blocked(
  person: unknown,
  view: ModerationView = get(moderation),
): boolean {
  return isBlocked(view, person);
}

/** The card address of a displayed record (its source holon for a partner's copy). */
export function addressOf(
  record: unknown,
  key: string | undefined,
  holon: string,
  lens: string,
): ItemRef | null {
  const r = record as { id?: unknown } | null;
  if (!r || typeof r !== "object") return null;
  return refOf(r.id == null && key ? { ...r, id: key } : r, { holon, lens });
}

function context(): { hs: HoloSphere; holon: string } {
  const hs = get(holosphereStore);
  const holon = get(homeHolonId);
  if (!hs || !holon) throw new Error("Sign in first.");
  if (bound.holon !== String(holon)) rebind(hs, String(holon));
  return { hs, holon: String(holon) };
}

/** Is someone signed in (so block and report have a holon to live in)? */
export const canModerate: Readable<boolean> = derived(
  [holosphereStore, homeHolonId],
  ([hs, holon]) => !!hs && !!holon,
);

/**
 * Block a person. Applies on this device at once; resolves once the block is
 * written to the person's own holon (rejects if that write failed — the block
 * then holds on this device only).
 */
export async function block(
  person: string,
  opts: { name?: string; aliases?: string[] } = {},
): Promise<void> {
  const { hs, holon } = context();
  apply(holon, [buildBlockEntry(person, opts)]);
  const entry = await blockPerson(hs, holon, person, opts);
  apply(holon, [entry]);
}

/** Unblock a person, here and in the person's holon. */
export async function unblock(person: string): Promise<void> {
  const { hs, holon } = context();
  const cur = blockedPeople(get(entriesStore)).find(
    (e) => e.person === normId(person),
  );
  if (cur) apply(holon, [withdrawEntry(cur)]);
  const entry = await unblockPerson(hs, holon, person);
  if (entry) apply(holon, [entry]);
}

export interface ReportForm {
  target: ItemRef;
  reason: ReportReason;
  note?: string;
  title?: string;
  author?: string | null;
  authorName?: string;
}

/**
 * Report a card to the ambassadors of the holon it lives in and hide it from
 * the reporter at once.
 */
export async function report(
  form: ReportForm,
  reporterName?: string,
): Promise<void> {
  const { hs, holon } = context();
  const hide = buildHideEntry(form.target, { title: form.title });
  apply(holon, [hide]);
  let res: Awaited<ReturnType<typeof reportContent>>;
  try {
    res = await reportContent(
      hs,
      {
        target: form.target,
        reason: form.reason,
        note: form.note,
        title: form.title,
        author: form.author ?? undefined,
        authorName: form.authorName,
        reporter: holon,
        reporterName,
      },
      { reporterHolon: holon },
    );
  } catch (err) {
    // Nothing reached the ambassadors: show the card again.
    apply(holon, [withdrawEntry(hide)]);
    throw err;
  }
  if (res.hidden) apply(holon, [res.hidden]);
}

/** The short confirmation a report or block shows ("Reported.", "Blocked."). */
export const moderationNotice = writable<{
  id: number;
  text: string;
  error?: boolean;
} | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

/** Show `text` for a few seconds, wherever the person is in the app. */
export function notify(text: string, error = false): void {
  const id = Date.now();
  moderationNotice.set({ id, text, error });
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(
    () => moderationNotice.set(null),
    error ? 6000 : 4000,
  );
}
