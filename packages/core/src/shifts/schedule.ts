// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A holon's shift schedule as every chat surface shows it: the date windows a
// member asks for (`today`, `tomorrow`, `week`, a date, "my next two weeks"),
// the schedule read from the lenses the shift wires fill, the directory that
// names its participants and collapses one person's keys, and the gate a
// take/drop must pass before a signup is published. Lifted from the Telegram
// bot's /shifts so every surface answers the same way.

import { userName } from '../identity/names.js';
import { enrolledPubkeys, hasCapacity, isEnrolled, latestRsvpFor, parseShiftDTag, sortOccurrences, type ShiftIdentityMap } from './protocol.js';
import { attestationIdentityMap, attestationNameMap, type IdentityAttestation } from './attestation.js';
import {
  SHIFTS_LENS,
  SHIFT_IDENTITY_LENS,
  SHIFT_RSVP_LENS,
  attestationsFrom,
  occurrenceId,
  toOccurrence,
  toRsvp,
  type ShiftIdentityRecord,
  type ShiftRecord,
  type ShiftRsvpRecord,
} from './wire.js';
import type { ShiftOccurrence, ShiftRsvp, ShiftRsvpStatus } from './types.js';

const DAY_S = 86400;
const HEX64 = /^[0-9a-f]{64}$/i;

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

export interface ShiftRange {
  /** Unix seconds; occurrences starting at or after this are in. */
  since: number;
  /** Unix seconds; occurrences starting at or before this are in. */
  until: number;
  /** Set when the range names one date (`YYYY-MM-DD`). */
  dateOnly?: string;
}

/**
 * `today | tomorrow | week | YYYY-MM-DD` (empty = week) → a window by shift
 * start, or null when the word is not one of those. Day windows reach half a
 * day either side of the UTC day, so a shift in any zone near UTC lands on
 * the day it is named for.
 */
export function shiftRange(arg: string | null | undefined, now: number = Math.floor(Date.now() / 1000)): ShiftRange | null {
  const d0 = new Date(now * 1000);
  const today = Math.floor(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate()) / 1000);
  const word = (arg ?? '').trim().toLowerCase();
  switch (word) {
    case 'today':
      return { since: today - DAY_S / 2, until: today + DAY_S * 1.5 };
    case 'tomorrow':
      return { since: today + DAY_S / 2, until: today + DAY_S * 2.5 };
    case '':
    case 'week':
      return { since: now - 3600, until: today + 7 * DAY_S };
    default: {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(word);
      if (!m) return null;
      const d = Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000);
      if (!Number.isFinite(d)) return null;
      return { since: d - DAY_S / 2, until: d + DAY_S * 1.5, dateOnly: `${m[1]}-${m[2]}-${m[3]}` };
    }
  }
}

/** The window "my shifts" covers: from an hour ago to two weeks ahead. */
export function myShiftsRange(now: number = Math.floor(Date.now() / 1000)): ShiftRange {
  return { since: now - 3600, until: now + 14 * DAY_S };
}

// ---------------------------------------------------------------------------
// The schedule, from the lenses
// ---------------------------------------------------------------------------

/** The store surface the schedule needs — a HoloSphere instance qualifies. */
export interface ShiftScheduleDB {
  getAll(holonId: string, lens: string): Promise<unknown>;
  getAllGlobal?(lens: string): Promise<unknown>;
}

export interface ShiftScheduleView {
  occurrences: ShiftOccurrence[];
  /** Signups, requests made on someone's behalf left out. */
  rsvps: ShiftRsvp[];
  attestations: IdentityAttestation[];
}

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/**
 * A holon's schedule in `range` (by shift start; the whole schedule when
 * omitted). The holon scopes it: the shift wire files each occurrence under
 * the holon its d tag names (`shift-<holon>-…`), after its coordinator pin
 * (`standardWires.shifts.coordinatorPubkey`) has dropped foreign authors.
 * A signup published by an agent on someone's behalf is a request, not
 * occupancy — the real one follows under the member's own key.
 */
export async function readShiftSchedule(
  db: ShiftScheduleDB,
  holonId: string | number,
  range: { since?: number; until?: number } = {},
): Promise<ShiftScheduleView> {
  const holon = String(holonId);
  const [occ, rsv, dir] = await Promise.all([
    Promise.resolve(db.getAll(holon, SHIFTS_LENS)).catch(() => []),
    Promise.resolve(db.getAll(holon, SHIFT_RSVP_LENS)).catch(() => []),
    db.getAllGlobal ? Promise.resolve(db.getAllGlobal(SHIFT_IDENTITY_LENS)).catch(() => []) : Promise.resolve([]),
  ]);
  const since = range.since ?? 0;
  const until = range.until ?? Infinity;
  return {
    occurrences: sortOccurrences(
      list<ShiftRecord>(occ)
        .filter((o) => o && typeof o.start === 'number' && o.start >= since && o.start <= until)
        .map(toOccurrence),
    ),
    rsvps: list<ShiftRsvpRecord>(rsv)
      .filter((r) => r && !r.request)
      .map(toRsvp),
    attestations: attestationsFrom(list<ShiftIdentityRecord>(dir)),
  };
}

// ---------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------

export interface ShiftDirectoryOptions {
  /** The holon's `users` lens records. */
  users?: Iterable<{ id?: string | number } & Record<string, unknown>>;
  attestations?: Iterable<IdentityAttestation>;
  /**
   * The member key of a users-lens id that is not itself a pubkey (a
   * Telegram id, derived by custody). Chat members are filed under their
   * pubkey and need no lookup.
   */
  pubkeyOf?: (userId: string) => string | null | undefined | Promise<string | null | undefined>;
  coordinatorPubkey?: string;
  blockedProviders?: Iterable<string>;
}

export interface ShiftDirectory {
  /** pubkey → display name. */
  names: Map<string, string>;
  /** pubkey → person (`telegram:<id>`), the collapse map for person-level resolution. */
  identity: Map<string, string>;
}

/**
 * Who the schedule's keys are: names from the holon's `users` lens first
 * (freshest for its members), then kind-31926 attestations (the
 * coordinator's directory outranking other providers); the identity map from
 * the same attestations. A key nobody names keeps resolving on its own — a
 * chat member with one derived key and no attestation is one person.
 */
export async function shiftDirectory(opts: ShiftDirectoryOptions): Promise<ShiftDirectory> {
  const names = new Map<string, string>();
  for (const user of opts.users ?? []) {
    if (user?.id === undefined || user.id === null || user.id === '') continue;
    const id = String(user.id);
    let pubkey: string | null | undefined = HEX64.test(id) ? id.toLowerCase() : null;
    if (!pubkey && opts.pubkeyOf) {
      try {
        pubkey = await opts.pubkeyOf(id);
      } catch {
        pubkey = null;
      }
    }
    if (pubkey) names.set(pubkey.toLowerCase(), userName(user as never, { lastName: 'initial', idFallback: false, unknown: 'Unknown User' }));
  }
  const atts = [...(opts.attestations ?? [])];
  let identity = new Map<string, string>();
  if (atts.length) {
    const o = { coordinatorPubkey: opts.coordinatorPubkey, blockedProviders: opts.blockedProviders };
    for (const [pk, name] of attestationNameMap(atts, o)) if (!names.has(pk)) names.set(pk, name);
    identity = attestationIdentityMap(atts, o);
  }
  return { names, identity };
}

// ---------------------------------------------------------------------------
// Finding a shift, and the take/drop gate
// ---------------------------------------------------------------------------

/**
 * The occurrence `shiftId` names in this holon: its full d tag
 * (`shift-<holon>-<date>-<code>`) or its lens id (`<date>-<code>`). A d tag
 * that names another holon is never found here.
 */
export function findShiftOccurrence(
  occurrences: Iterable<ShiftOccurrence>,
  holonId: string | number,
  shiftId: string,
): ShiftOccurrence | null {
  const id = String(shiftId ?? '').trim();
  const holon = String(holonId);
  if (!id) return null;
  const parsed = parseShiftDTag(id);
  if (parsed) {
    if (parsed.kind !== 'shift' || parsed.groupId !== holon) return null;
  }
  for (const o of occurrences) {
    if (o.groupId !== holon) continue;
    if (parsed ? o.dTag === id : occurrenceId(o.date, o.code) === id) return o;
  }
  return null;
}

export type ShiftRsvpRefusal = 'already-on' | 'full' | 'not-on';

export type ShiftRsvpDecision =
  | { ok: true; previous?: ShiftRsvp }
  | { ok: false; reason: ShiftRsvpRefusal; message: string };

/**
 * May `pubkey` (judged as their PERSON across attestation-linked keys) take
 * or drop this shift? Capacity is cooperative — the relay does not enforce
 * it — so this gate runs before every publish. On success `previous` is the
 * person's newest signup, which the new RSVP must out-timestamp.
 */
export function decideShiftRsvp(
  occurrence: Pick<ShiftOccurrence, 'address' | 'capacity'>,
  pubkey: string,
  status: ShiftRsvpStatus,
  rsvps: Iterable<ShiftRsvp>,
  identity?: ShiftIdentityMap,
): ShiftRsvpDecision {
  const all = [...rsvps];
  const previous = latestRsvpFor(occurrence, pubkey, all, identity);
  if (status === 'accepted') {
    if (previous?.status === 'accepted') return { ok: false, reason: 'already-on', message: 'You are already on this shift.' };
    if (!hasCapacity(occurrence, all, identity)) return { ok: false, reason: 'full', message: 'This shift is already full.' };
  } else if (previous?.status !== 'accepted') {
    return { ok: false, reason: 'not-on', message: 'You are not on this shift.' };
  }
  return previous ? { ok: true, previous } : { ok: true };
}

/** The confirmation a successful take/drop answers with. */
export function shiftRsvpConfirmation(status: ShiftRsvpStatus, occurrence: Pick<ShiftOccurrence, 'title' | 'date'>): string {
  return status === 'accepted' ? `You're on ${occurrence.title} ${occurrence.date}` : `Dropped ${occurrence.title} ${occurrence.date}`;
}

// ---------------------------------------------------------------------------
// One row of a board
// ---------------------------------------------------------------------------

export interface ShiftSummary {
  /** The d tag — what take/drop name the shift by. */
  id: string;
  date: string;
  code: string;
  title: string;
  start: number;
  end: number;
  tzid?: string;
  location?: string;
  capacity?: number;
  /** Signed-up people, one per person. */
  enrolled: Array<{ pubkey: string; name?: string }>;
  full: boolean;
  /** Whether the viewer (as their person) is signed up. */
  mine: boolean;
}

/** An occurrence as a board shows it to `viewer` (a pubkey, or null). */
export function summarizeShift(
  occurrence: ShiftOccurrence,
  rsvps: ShiftRsvp[],
  directory: Partial<ShiftDirectory> = {},
  viewer?: string | null,
): ShiftSummary {
  const enrolled = enrolledPubkeys(occurrence, rsvps, directory.identity).map((pk) => {
    const name = directory.names?.get(pk.toLowerCase());
    return name ? { pubkey: pk, name } : { pubkey: pk };
  });
  return {
    id: occurrence.dTag,
    date: occurrence.date,
    code: occurrence.code,
    title: occurrence.title,
    start: occurrence.start,
    end: occurrence.end,
    ...(occurrence.startTzid ? { tzid: occurrence.startTzid } : {}),
    ...(occurrence.location ? { location: occurrence.location } : {}),
    ...(occurrence.capacity !== undefined ? { capacity: occurrence.capacity } : {}),
    enrolled,
    full: !hasCapacity(occurrence, rsvps, directory.identity),
    mine: viewer ? isEnrolled(occurrence, viewer, rsvps, directory.identity) : false,
  };
}

/** The occurrences `pubkey` (as their person) is signed up for. */
export function shiftsOf(
  occurrences: Iterable<ShiftOccurrence>,
  pubkey: string,
  rsvps: ShiftRsvp[],
  identity?: ShiftIdentityMap,
): ShiftOccurrence[] {
  return [...occurrences].filter((o) => isEnrolled(o, pubkey, rsvps, identity));
}

// ---------------------------------------------------------------------------
// Relays
// ---------------------------------------------------------------------------

/** Default shift relay when nothing is configured. */
export const DEFAULT_SHIFT_RELAY = 'wss://relay.holons.io';

/** `SHIFTS_RELAYS`, else `HOLOSPHERE_RELAYS`, else the default — comma-separated. */
export function shiftRelaysFromEnv(env: Record<string, string | undefined>): string[] {
  const raw = env.SHIFTS_RELAYS || env.HOLOSPHERE_RELAYS || DEFAULT_SHIFT_RELAY;
  return raw
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);
}
