// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// What a chat bot's rendered boards show — the WhatsApp/Signal counterpart
// of the Telegram bot's task wall, calendar and roles images. Which records
// count as open tasks or upcoming events is core's placement rule
// (`tasks/placement.ts`, the same one the kiosk and web walls use); this
// module only turns it into rows, and the chat UI only draws them.

import { parseInstant, zonedWallClock } from '../datetime/index.js';
import { isZonedValue } from '../tasks/schedule.js';
import { questKind } from '../tasks/kind.js';
import { agendaEntries, taskWallPlacement } from '../tasks/placement.js';
import type { Quest } from '../tasks/types.js';

/**
 * When a board is drawn: the instant, and the timezone the group reads its
 * clock in (the process's own when absent). Stored times are UTC instants;
 * a board shows them on that wall clock.
 */
export interface BoardClock {
  now: Date;
  timeZone?: string;
}

export interface BoardPerson {
  id?: string;
  name: string;
}

export interface TaskRow {
  id: string;
  title: string;
  status: string;
  people: string[];
  /** Naive local start/due on the board's wall clock (a bare date when all-day). */
  due?: string;
  /** A task, or an event still to come — the wall carries both (core placement). */
  kind: 'task' | 'event';
}

export interface EventRow {
  id: string;
  title: string;
  /** Naive local start on the board's wall clock (a bare date when all-day). */
  when: string;
  location?: string;
  people: number;
}

export interface RoleRow {
  id: string;
  title: string;
  holders: string[];
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

/** A display name for a participant-ish value (user object, username string). */
export function personName(p: unknown): string {
  if (typeof p === 'string') return p.trim();
  const r = rec(p);
  if (!r) return '';
  const full = [str(r.first_name), str(r.last_name)].filter(Boolean).join(' ');
  return full || str(r.name) || str(r.username) || (str(r.id) ? `#${str(r.id).slice(0, 6)}` : '');
}

function people(list: unknown): string[] {
  return Array.isArray(list) ? list.map(personName).filter(Boolean) : [];
}

function alive(r: Record<string, unknown>): boolean {
  return r._deleted !== true && Boolean(str(r.title));
}

/**
 * A stored start, read on the board's wall clock. Bare dates and zone-less
 * wall-clock times stay as written; only a real instant is converted.
 */
export function boardWhen(stored: string, timeZone?: string): string {
  if (!/T\d\d:/.test(stored)) return stored.slice(0, 10);
  if (!isZonedValue(stored)) return stored.slice(0, 16);
  const d = parseInstant(stored);
  return d ? zonedWallClock(d, timeZone).slice(0, 16) : stored;
}

/**
 * The task wall, as core places it ({@link taskWallPlacement}): open tasks,
 * plus events still to come (today's stay until the day is over), a
 * recurring series once under its next open repeat. Ordered like the wall:
 * `orderIndex` first, then oldest.
 */
export function taskBoard(
  items: unknown[],
  clock: BoardClock,
  limit = 15
): { rows: TaskRow[]; more: number } {
  const open: Array<{ r: Record<string, unknown>; due: string }> = [];
  for (const r of (Array.isArray(items) ? items : []).map(rec)) {
    if (!r || !alive(r)) continue;
    const place = taskWallPlacement(r as Quest, clock.now, clock.timeZone);
    if (!place) continue;
    const stored = place.occurrence?.when ?? (place.due ? str(r.when) : '');
    open.push({ r, due: stored ? boardWhen(stored, clock.timeZone) : '' });
  }
  open.sort((a, b) => {
    const oa = typeof a.r.orderIndex === 'number' ? a.r.orderIndex : Number.POSITIVE_INFINITY;
    const ob = typeof b.r.orderIndex === 'number' ? b.r.orderIndex : Number.POSITIVE_INFINITY;
    if (oa !== ob) return oa - ob;
    return str(a.r.created).localeCompare(str(b.r.created));
  });
  const rows = open.slice(0, limit).map(({ r, due }) => ({
    id: str(r.id),
    title: str(r.title),
    status: str(r.status) || 'ongoing',
    people: people(r.participants),
    kind: questKind(r) === 'event' ? ('event' as const) : ('task' as const),
    ...(due ? { due } : {}),
  }));
  return { rows, more: Math.max(0, open.length - rows.length) };
}

/**
 * The agenda from today for `days` days, as core places it
 * ({@link agendaEntries}): dated tasks and events still open, soonest
 * first — an event that began earlier today included, a recurring quest once
 * per repeat still to do in the window.
 */
export function calendarBoard(
  items: unknown[],
  clock: BoardClock,
  days = 14,
  limit = 15
): { rows: EventRow[]; more: number } {
  const dated: Array<{ r: Record<string, unknown>; at: number; when: string }> = [];
  for (const r of (Array.isArray(items) ? items : []).map(rec)) {
    if (!r || !alive(r)) continue;
    for (const e of agendaEntries(r as Quest, clock.now, days, clock.timeZone))
      dated.push({ r, at: e.start.getTime(), when: boardWhen(e.when, clock.timeZone) });
  }
  // By wall-clock start; an all-day item sorts at the top of its day.
  dated.sort((a, b) => a.when.localeCompare(b.when) || a.at - b.at);
  const rows = dated.slice(0, limit).map(({ r, when }) => ({
    id: str(r.id),
    title: str(r.title),
    when,
    ...(str(r.location) ? { location: str(r.location) } : {}),
    people: Array.isArray(r.participants) ? r.participants.length : 0,
  }));
  return { rows, more: Math.max(0, dated.length - rows.length) };
}

/** Roles and who holds them, by title. */
export function rolesBoard(items: unknown[], limit = 20): { rows: RoleRow[]; more: number } {
  const roles = (Array.isArray(items) ? items : [])
    .map(rec)
    .filter((r): r is Record<string, unknown> => !!r && alive(r))
    .sort((a, b) => str(a.title).localeCompare(str(b.title)));
  const rows = roles.slice(0, limit).map((r) => ({ id: str(r.id), title: str(r.title), holders: people(r.participants) }));
  return { rows, more: Math.max(0, roles.length - rows.length) };
}
