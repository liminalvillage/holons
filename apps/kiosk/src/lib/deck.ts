// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pure logic for the Tasks "Choose" deck (ChooseDeck.svelte): the gesture —
// where a drag points, how far along it is, whether letting go commits it —
// the card's 2D drag transform, how cards are dealt in small circles, and
// each person's frozen deck per hub. No Svelte, no Holosphere — ChooseDeck
// renders these, membership.ts writes the outcome.

import type { BacklogTask } from "./data";

/** Where a committed swipe went: left = skip, right = join, up = like. */
export type SwipeDirection = "left" | "right" | "up";

// ── The gesture ─────────────────────────────────────────────────────────────

/** Fraction of the card's width a drag has to travel to commit. */
export const THRESHOLD = 0.3;
/** A flick this fast (px/ms) commits even when short… */
export const FLICK = 0.6;
/** …once it has moved at least this far (px). */
export const FLICK_MIN = 24;
/** Less movement than this (px) is a tap. */
export const TAP_SLOP = 8;

const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));

/**
 * Which answer a drag points at, or null (down, or nowhere yet). Up wins a
 * diagonal only while the lift clearly dominates, so a flick to a corner
 * still reads as left/right; a downward drag never answers.
 */
export function intentOf(dx: number, dy: number): SwipeDirection | null {
  const ax = Math.abs(dx);
  const lift = -dy;
  if (lift > 0 && lift > ax * 1.1) return lift >= TAP_SLOP ? "up" : null;
  if (ax < TAP_SLOP || ax < Math.abs(dy) * 0.6) return null;
  return dx > 0 ? "right" : "left";
}

export interface Drag {
  /** Displacement from the press, px. */
  dx: number;
  dy: number;
  /** Release velocity, px/ms (0 for a held release). */
  vx: number;
  vy: number;
  /** The card's width, px. */
  width: number;
}

/** 0..1: how close the drag is to committing (1 = past the threshold). */
export function progress(d: Pick<Drag, "dx" | "dy" | "width">): number {
  const intent = intentOf(d.dx, d.dy);
  if (!intent) return 0;
  const along = intent === "up" ? -d.dy : Math.abs(d.dx);
  return clamp(along / (THRESHOLD * Math.max(1, d.width)), 0, 1);
}

/** The answer a release commits — by distance or by a flick — or null to spring back. */
export function decide(d: Drag): SwipeDirection | null {
  const intent = intentOf(d.dx, d.dy);
  if (!intent) return null;
  if (progress(d) >= 1) return intent;
  if (intent === "up")
    return -d.vy >= FLICK && -d.dy >= FLICK_MIN ? intent : null;
  const v = intent === "right" ? d.vx : -d.vx;
  return v >= FLICK && Math.abs(d.dx) >= FLICK_MIN ? intent : null;
}

/** A press that barely moved. */
export function isTap(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) < TAP_SLOP;
}

// ── The drag ────────────────────────────────────────────────────────────────

/** How much the card leans per pixel of horizontal drag, degrees. */
const LEAN_DEG_PER_PX = 0.08;

/**
 * The top card's transform while it tracks the finger: plain 2D (translate +
 * a lean), so the drag costs one composited transform a frame. The stack and
 * the fly-offs are CSS (ChooseDeck's styles), started from this transform.
 */
export function dragTransform(dx: number, dy: number): string {
  const deg = Math.round(clamp(dx * LEAN_DEG_PER_PX, -30, 30) * 10) / 10 + 0;
  return `translate(${Math.round(dx)}px, ${Math.round(dy)}px) rotate(${deg}deg)`;
}

// ── Circles ─────────────────────────────────────────────────────────────────

/**
 * Cards per circle. The deck never deals the whole backlog at once — a
 * handful to answer, then an end that offers the next circle.
 */
export const CIRCLE = 7;

/**
 * The next circle: up to CIRCLE cards of the deck (already in dealing order)
 * that this session has not dealt yet.
 */
export function nextCircle<T extends { id: string }>(
  deck: readonly T[],
  seen: ReadonlySet<string>,
): T[] {
  return deck.filter((t) => !seen.has(t.id)).slice(0, CIRCLE);
}

/**
 * A circle's frozen cards with today's data: each one replaced by its live
 * version while the backlog still has it (nothing reshuffles under the
 * finger, but a card shows what changed — a new joiner, a heart).
 */
export function hydrate<T extends { id: string }>(
  snapshot: readonly T[],
  live: readonly T[],
): T[] {
  const byId = new Map(live.map((x) => [x.id, x]));
  return snapshot.map((x) => byId.get(x.id) ?? x);
}

/**
 * One person's progress through one hub's deck. A deck is personal: what
 * someone skipped, and the order their cards were dealt in, must never leak
 * to the next person at a shared screen, to another hub (quest ids are
 * Telegram message ids and collide across chats), or follow other people's
 * likes (the wall's "most loved" sort re-ranks live; a deck does not).
 */
export interface DeckState {
  /** Card ids this person has dealt with — skipped, joined, or liked. */
  dismissed: ReadonlySet<string>;
  /**
   * Every card id in the order it was first dealt. Frozen: later re-ranks of
   * the backlog don't move a card, new cards join at the back, and an id that
   * is momentarily absent (search filter, a live update in flight) keeps its
   * place for when it returns.
   */
  order: readonly string[];
}

export const EMPTY_DECK: DeckState = { dismissed: new Set(), order: [] };

/** Deck owner when nobody is logged in (skipping needs no login). */
const ANON = "anon";

/** Joins hub and person in a deck key; a space never occurs in either id. */
const SEP = " ";

/** The key a deck is kept under: one per hub, per person (or the anonymous visitor). */
export function deckKey(
  holon: string | null | undefined,
  uid: string | number | null | undefined,
): string {
  return `${holon ?? ""}${SEP}${uid ?? ANON}`;
}

/** Whether `key` belongs to `uid` (null = the anonymous visitor). */
function ownedBy(
  key: string,
  uid: string | number | null | undefined,
): boolean {
  return key.slice(key.indexOf(SEP) + 1) === String(uid ?? ANON);
}

/**
 * The decks that survive a change of who is at the screen: only the new
 * person's own. Logging out ends the previous person's session, so their
 * skipped cards return next time — and nobody inherits anybody's deck.
 */
export function decksFor<T>(
  all: ReadonlyMap<string, T>,
  uid: string | number | null | undefined,
): Map<string, T> {
  return new Map([...all].filter(([key]) => ownedBy(key, uid)));
}

/**
 * The frozen dealing order extended with any card not dealt yet. Returns
 * `prev` itself when nothing is new, so callers can skip a store write.
 */
export function dealOrder(
  prev: readonly string[],
  tasks: readonly BacklogTask[],
): readonly string[] {
  const seen = new Set(prev);
  const added = tasks.map((t) => t.id).filter((id) => !seen.has(id));
  return added.length ? [...prev, ...added] : prev;
}

/**
 * The deck in dealing order: the (already search-filtered) backlog in this
 * person's frozen `order`, minus the cards they have dealt with, and minus
 * tasks still blocked by open dependencies — the deck is "where should focus
 * go now", so it deals only the graph's current leaves. Tasks the user
 * already joined stay in — they show a JOINED ribbon and a right-swipe is a
 * no-op. A card not in `order` yet is dealt last, in backlog order.
 */
export function deckTasks(
  tasks: BacklogTask[],
  dismissed: ReadonlySet<string>,
  order: readonly string[] = [],
): BacklogTask[] {
  const open = tasks.filter((t) => t.unmetDeps === 0 && !dismissed.has(t.id));
  if (!order.length) return open;
  const rank = new Map(order.map((id, i) => [id, i] as const));
  const at = (t: BacklogTask) => rank.get(t.id) ?? Number.MAX_SAFE_INTEGER;
  // Array.prototype.sort is stable, so undealt cards keep their backlog order.
  return [...open].sort((a, b) => at(a) - at(b));
}
