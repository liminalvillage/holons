// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// What a chat bot's rendered boards show — the WhatsApp/Signal counterpart
// of the Telegram bot's task wall, calendar and roles images. Which records
// count as open tasks, upcoming events or held roles is decided here (on
// top of `questKind`); the chat UI only draws the rows.

import { isAgendaQuest, isTaskQuest } from '../tasks/kind.js';
import { isRecurring, questOccurrences } from '../tasks/recurrence.js';

export interface BoardPerson {
  id?: string;
  name: string;
}

export interface TaskRow {
  id: string;
  title: string;
  status: string;
  people: string[];
  due?: string;
}

export interface EventRow {
  id: string;
  title: string;
  /** Naive local ISO start, as stored. */
  when: string;
  location?: string;
  people: number;
}

export interface RoleRow {
  id: string;
  title: string;
  holders: string[];
}

/** Statuses that take a task off the board. */
const CLOSED = new Set(['completed', 'cancelled', 'canceled', 'stopped', 'done', 'archived']);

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

/** Open tasks, oldest first (orderIndex wins when set), capped. */
export function taskBoard(items: unknown[], limit = 15): { rows: TaskRow[]; more: number } {
  const open = (Array.isArray(items) ? items : [])
    .map(rec)
    .filter((r): r is Record<string, unknown> => !!r && alive(r) && isTaskQuest(r))
    .filter((r) => !CLOSED.has(str(r.status).toLowerCase()));
  open.sort((a, b) => {
    const oa = typeof a.orderIndex === 'number' ? a.orderIndex : Number.POSITIVE_INFINITY;
    const ob = typeof b.orderIndex === 'number' ? b.orderIndex : Number.POSITIVE_INFINITY;
    if (oa !== ob) return oa - ob;
    return str(a.created).localeCompare(str(b.created));
  });
  const rows = open.slice(0, limit).map((r) => ({
    id: str(r.id),
    title: str(r.title),
    status: str(r.status) || 'ongoing',
    people: people(r.participants),
    ...(str(r.when) ? { due: str(r.when) } : {}),
  }));
  return { rows, more: Math.max(0, open.length - rows.length) };
}

/**
 * Dated tasks and events from `now` (naive local ISO, same clock as the
 * stored `when`) for `days` days, soonest first. A recurring quest shows
 * once per repeat still to do in the window (core's read-side expansion,
 * `questOccurrences`) — never only at the date its series began.
 */
export function calendarBoard(items: unknown[], now: string, days = 14, limit = 15): { rows: EventRow[]; more: number } {
  const from = now.slice(0, 16);
  const end = addDays(now, days).slice(0, 16);
  // From the start of today: an all-day item of today is still ahead.
  const today = now.slice(0, 10);
  const window = { start: new Date(`${today}T00:00:00`), end: new Date(addDays(now, days)) };
  const dated: Array<{ r: Record<string, unknown>; when: string }> = [];
  for (const r of (Array.isArray(items) ? items : []).map(rec)) {
    if (!r || !alive(r) || !isAgendaQuest(r) || CLOSED.has(str(r.status).toLowerCase())) continue;
    if (isRecurring(r) && !Number.isNaN(window.start.getTime())) {
      for (const o of questOccurrences(r, window, MAX_REPEATS)) if (!o.completed) dated.push({ r, when: o.when });
      continue;
    }
    const w = str(r.when).slice(0, 16);
    const until = (str(r.ends) || str(r.when)).slice(0, 16);
    const ahead = until.length <= 10 ? until >= today : until >= from;
    if (Boolean(w) && ahead && w < end) dated.push({ r, when: str(r.when) });
  }
  dated.sort((a, b) => a.when.localeCompare(b.when));
  const rows = dated.slice(0, limit).map(({ r, when }) => ({
    id: str(r.id),
    title: str(r.title),
    when,
    ...(str(r.location) ? { location: str(r.location) } : {}),
    people: Array.isArray(r.participants) ? r.participants.length : 0,
  }));
  return { rows, more: Math.max(0, dated.length - rows.length) };
}

/** Repeats of one series a board looks through (a daily task, a year back). */
const MAX_REPEATS = 400;

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso.slice(0, 19)}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 19);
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
