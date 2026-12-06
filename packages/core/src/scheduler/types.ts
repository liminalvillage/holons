// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/scheduler — type definitions.
//
// Platform-agnostic scheduling: reminders (one-shot or recurring) persisted per
// holon. Distilled from packages/telegram-ui/src/Scheduler.js, keeping the
// time/recurrence math and persistence here while delivery (sending the
// message) stays in each UI.

/** Supported recurrence cadences. */
export type Frequency =
  | 'hourly'
  | 'daily'
  | 'weekly'
  | 'biweekly'
  | 'monthly'
  | 'quarterly'
  | 'yearly';

export const FREQUENCIES: Frequency[] = [
  'hourly',
  'daily',
  'weekly',
  'biweekly',
  'monthly',
  'quarterly',
  'yearly',
];

/**
 * Cron-runtime-only extra cadences (sub-minute and six-month). NOT part of the
 * canonical `Frequency` set that tick runtimes (`nextOccurrence`) handle — only
 * `cronExpression` accepts them.
 */
export type CronCadence = Frequency | '1min' | '30sec' | 'sixmonths';

/** A scheduled reminder. One-shot when `frequency` is null/absent. */
export interface Reminder {
  id: string;
  holonId: string;
  text: string;
  /** ISO timestamp of the next fire. */
  fireAt: string;
  createdBy?: string | number;
  /** UI-specific delivery target (e.g. Discord channel id). */
  channelId?: string;
  frequency?: Frequency | null;
  created?: string;
  /**
   * One-shot only: ISO time a bot delivered it (see `settleReminder`). A
   * delivered reminder is never due again, whichever bot reads it.
   */
  deliveredAt?: string;
  /** One-shot only: ISO time a bot found it too late to send (past the grace). */
  missedAt?: string;
  /** Who settled it (the delivering bot's pubkey), when known. */
  deliveredBy?: string;
  [key: string]: unknown;
}

/** Minimal Holosphere surface used by the scheduler persistence helpers. */
export interface SchedulerDB {
  get(holonId: string, lens: string, key?: string | number): Promise<unknown>;
  getAll(holonId: string, lens: string): Promise<unknown[]>;
  put(holonId: string, lens: string, value: unknown): Promise<unknown>;
  delete(holonId: string, lens: string, key: string | number): Promise<unknown>;
}
