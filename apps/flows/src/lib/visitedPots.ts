// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Pots this device has opened, for getting back to one in a tap: the
// home Pot, the ones a link led to, the ones started here. Device-only —
// localStorage, never a relay — and curated by the person: a Pot can be
// kept (never dropped by the cap), removed, or made the home Pot.
//
// Which Pot is home is not kept here (`flows_pot`, `config.ts`): the list
// only says where the device has been, and is told which one is home so
// that one is never dropped. The bookkeeping is pure; the two functions at
// the bottom are the storage around it.

/** One Pot the device has opened. */
export interface VisitedPot {
  id: string;
  /** Its name as last seen; absent until one was read. */
  name?: string;
  /** When it was last opened (ms epoch). */
  at: number;
  /** Kept by the person: listed above the rest, never dropped by the cap. */
  kept?: true;
}

export const VISITED_KEY = "flows_pots_visited";
/** How many Pots are remembered. Kept ones and home do not count against being dropped. */
export const VISITED_CAP = 30;
/** No name is that long; a stored one that is was not written by this app. */
const NAME_MAX = 120;
const ID_MAX = 200;

const clean = (v: unknown): string => String(v ?? "").trim();

/** A name worth remembering: not empty, not just the id again. */
function nameOf(id: string, name: unknown): string {
  const n = typeof name === "string" ? name.trim().slice(0, NAME_MAX) : "";
  return n && n !== id ? n : "";
}

/**
 * What is stored, read tolerantly: anything that is not a list of entries
 * with an id is dropped — entry by entry, so one bad row does not lose the
 * rest — and a Pot listed twice is kept once (its most recent opening).
 */
export function parseVisited(raw: string | null | undefined): VisitedPot[] {
  if (!raw) return [];
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(doc)) return [];
  const byId = new Map<string, VisitedPot>();
  for (const row of doc) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== "string") continue;
    const id = r.id.trim();
    if (!id || id.length > ID_MAX) continue;
    const at =
      typeof r.at === "number" && Number.isFinite(r.at) && r.at > 0 ? r.at : 0;
    const name = nameOf(id, r.name);
    const had = byId.get(id);
    const entry: VisitedPot = {
      id,
      at: Math.max(at, had?.at ?? 0),
      ...(name || had?.name ? { name: name || had?.name } : {}),
      ...(r.kept === true || had?.kept ? { kept: true as const } : {}),
    };
    byId.set(id, entry);
  }
  return byRecent([...byId.values()]);
}

const byRecent = (list: VisitedPot[]): VisitedPot[] =>
  [...list].sort((a, z) => z.at - a.at || a.id.localeCompare(z.id));

/**
 * Drop the oldest Pots past the cap. Home and the kept ones are never
 * dropped — nor the one opened last — so a person who keeps more than the
 * cap simply has a longer list.
 */
function capped(list: VisitedPot[], home: string, cap: number): VisitedPot[] {
  const sorted = byRecent(list);
  let over = sorted.length - Math.max(1, cap);
  if (over <= 0) return sorted;
  const out: VisitedPot[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    if (over > 0 && i > 0 && !p.kept && p.id !== home) over--;
    else out.push(p);
  }
  return out.reverse();
}

/**
 * The list after `id` was opened: it moves to the front (or is added),
 * keeping whether it was kept, and its name unless a new one is given.
 */
export function noteVisit(
  list: VisitedPot[],
  pot: { id: string; name?: string | null },
  opts: { now?: number; home?: string; cap?: number } = {},
): VisitedPot[] {
  const id = clean(pot.id);
  if (!id || id.length > ID_MAX) return list;
  const had = list.find((p) => p.id === id);
  const name = nameOf(id, pot.name) || had?.name || "";
  const entry: VisitedPot = {
    id,
    at: opts.now ?? Date.now(),
    ...(name ? { name } : {}),
    ...(had?.kept ? { kept: true as const } : {}),
  };
  return capped(
    [entry, ...list.filter((p) => p.id !== id)],
    clean(opts.home),
    opts.cap ?? VISITED_CAP,
  );
}

/**
 * The list with the names the app has learnt since (`id → name`). Only Pots
 * already listed are touched; the same list (by identity) comes back when
 * nothing changed, so a store need not be written.
 */
export function withNames(
  list: VisitedPot[],
  names: Record<string, string | null | undefined>,
): VisitedPot[] {
  let changed = false;
  const out = list.map((p) => {
    const name = nameOf(p.id, names[p.id]);
    if (!name || name === p.name) return p;
    changed = true;
    return { ...p, name };
  });
  return changed ? out : list;
}

/** Keep a Pot (or stop keeping it). A Pot not listed is left alone. */
export function keepVisited(
  list: VisitedPot[],
  id: string,
  on: boolean,
  opts: { home?: string; cap?: number } = {},
): VisitedPot[] {
  if (!list.some((p) => p.id === id && !!p.kept !== on)) return list;
  const out = list.map((p): VisitedPot => {
    if (p.id !== id) return p;
    const { kept: _kept, ...rest } = p;
    return on ? { ...rest, kept: true } : rest;
  });
  // Letting one go may put the list over the cap again.
  return capped(out, clean(opts.home), opts.cap ?? VISITED_CAP);
}

/** Forget a Pot. Home cannot be removed, only replaced. */
export function removeVisited(
  list: VisitedPot[],
  id: string,
  home = "",
): VisitedPot[] {
  if (id === home || !list.some((p) => p.id === id)) return list;
  return list.filter((p) => p.id !== id);
}

/** A Pot as the list shows it. */
export interface PotRow extends VisitedPot {
  home: boolean;
}

/**
 * The list as shown: home first, then the kept ones, then the rest, each
 * most recent first. Home is listed even when the list never recorded it.
 */
export function orderVisited(list: VisitedPot[], home = ""): PotRow[] {
  const rows = byRecent(list).map((p) => ({ ...p, home: p.id === home }));
  if (home && !rows.some((r) => r.home))
    rows.push({ id: home, at: 0, home: true });
  const rank = (r: PotRow) => (r.home ? 0 : r.kept ? 1 : 2);
  return rows.sort((a, z) => rank(a) - rank(z));
}

/** The list kept on this device. Quiet: none when storage cannot be read. */
export function readVisited(): VisitedPot[] {
  if (typeof localStorage === "undefined") return [];
  try {
    return parseVisited(localStorage.getItem(VISITED_KEY));
  } catch {
    return [];
  }
}

export function writeVisited(list: VisitedPot[]): void {
  try {
    if (list.length) localStorage.setItem(VISITED_KEY, JSON.stringify(list));
    else localStorage.removeItem(VISITED_KEY);
  } catch {
    /* private mode: the list lasts this visit */
  }
}
