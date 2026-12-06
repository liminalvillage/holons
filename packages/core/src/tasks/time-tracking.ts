// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Hours a member logs on a quest: `timeTracking[userId]`, which completion
// turns into one hour expense per member (completion-plan.ts). Extracted from
// packages/telegram-ui/src/Quests.ts (`handleTimeTracking`), where it lived
// inline behind the ±15 min / ±1 h buttons. Same data effect:
//
// - adding hours makes the member a participant (they did the work);
// - removing more than they logged is refused (never below zero);
// - removing down to exactly zero takes them off the participants, unless
//   they started the quest or appreciated it;
// - a completed quest is closed to time logging.

import type { Quest, QuestParticipant } from './types.js';

export type LogTimeResult =
  | { ok: true; task: Quest; logged: number }
  | {
      ok: false;
      reason: 'completed' | 'invalid' | 'insufficient';
      /** Hours the member had logged (for `insufficient`). */
      logged: number;
    };

const sameId = (a: unknown, b: unknown): boolean => a != null && b != null && String(a) === String(b);

// Quarter-hour steps are exact in binary; arbitrary decimals are not. Keep the
// stored total free of float dust so "back to zero" really is zero.
const tidy = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * Add (positive `hours`) or remove (negative) time the member logged on the
 * quest. Pure: returns a copy, or why the change is refused.
 */
export function logTime(quest: Quest, user: QuestParticipant, hours: number): LogTimeResult {
  const key = String(user?.id ?? '');
  const tracking = { ...((quest.timeTracking ?? {}) as Record<string, number>) };
  const logged = Number(tracking[key]) || 0;
  if (!key || !Number.isFinite(hours) || hours === 0) return { ok: false, reason: 'invalid', logged };
  if (quest.status === 'completed') return { ok: false, reason: 'completed', logged };

  const participants = Array.isArray(quest.participants) ? [...quest.participants] : [];
  if (hours > 0) {
    tracking[key] = tidy(logged + hours);
    if (!participants.some((p) => sameId(p?.id, key))) participants.push(user);
    return { ok: true, task: { ...quest, timeTracking: tracking, participants }, logged: tracking[key] };
  }

  const amount = -hours;
  if (logged < amount) return { ok: false, reason: 'insufficient', logged };
  tracking[key] = tidy(logged - amount);
  let nextParticipants = participants;
  const appreciated = Array.isArray(quest.appreciation)
    ? quest.appreciation.some((u: any) => sameId(u?.id ?? u, key))
    : false;
  if (tracking[key] === 0 && !sameId(quest.initiator?.id, key) && !appreciated) {
    nextParticipants = participants.filter((p) => !sameId(p?.id, key));
  }
  return {
    ok: true,
    task: { ...quest, timeTracking: tracking, participants: nextParticipants },
    logged: tracking[key],
  };
}
