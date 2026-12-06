// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/appreciation — one member appreciating another, whole: the
// `appreciations` record plus the running tallies on both `users` profiles
// (`appreciationReceived` on the recipient, `appreciationGiven` on the
// sender). Extracted from packages/telegram-ui/src/Quests.ts
// (`sendAppreciation`), which did all three writes inline.

import { getUserProfile } from '../users/profile.js';
import type { UserDB, UserProfile } from '../users/types.js';
import { applyGiven, applyReceived, createAppreciation } from './operations.js';
import { saveAppreciation } from './persistence.js';
import type { Appreciation, AppreciationActor } from './types.js';

export interface GiveAppreciationInput {
  holonId: string | number;
  from: AppreciationActor;
  to: AppreciationActor;
  /** Positive whole number; defaults to 1 (see {@link createAppreciation}). */
  amount?: number;
  reason?: string;
  /** Epoch ms; also the record id unless `id` is given. */
  now?: number;
  id?: string;
}

export type GiveAppreciationResult =
  | {
      ok: true;
      appreciation: Appreciation;
      /** The tallies after this appreciation (null when a profile could not be updated). */
      received: number | null;
      given: number | null;
    }
  | { ok: false; reason: 'self' | 'invalid' };

const asUser = (a: AppreciationActor) => ({
  id: a.id,
  username: a.username ?? undefined,
  first_name: a.first_name ?? undefined,
});

/**
 * Record an appreciation and bump both members' tallies. A member cannot
 * appreciate themself. The record is written first; a profile write that
 * fails afterwards leaves its tally null in the result (the bot's behaviour:
 * the appreciation stands, the counter is best-effort).
 */
export async function giveAppreciation(
  db: UserDB,
  input: GiveAppreciationInput
): Promise<GiveAppreciationResult> {
  const holonId = String(input.holonId ?? '').trim();
  if (!holonId || input.from?.id == null || input.to?.id == null) return { ok: false, reason: 'invalid' };
  if (String(input.from.id) === String(input.to.id)) return { ok: false, reason: 'self' };
  const now = input.now ?? Date.now();
  const appreciation = createAppreciation({
    id: input.id ?? String(now),
    from: input.from,
    to: input.to,
    amount: input.amount,
    reason: input.reason,
    date: now,
    holonId,
  });
  await saveAppreciation(db, appreciation);

  const bump = async (
    who: AppreciationActor,
    apply: typeof applyReceived,
    field: 'appreciationReceived' | 'appreciationGiven'
  ): Promise<number | null> => {
    try {
      const profile = await getUserProfile(db, asUser(who), holonId);
      if (!profile) return null;
      const next = apply(profile as never, appreciation.amount);
      await db.put(holonId, 'users', next as unknown as UserProfile);
      return Number(next[field] ?? 0);
    } catch {
      return null;
    }
  };
  const received = await bump(input.to, applyReceived, 'appreciationReceived');
  const given = await bump(input.from, applyGiven, 'appreciationGiven');
  return { ok: true, appreciation, received, given };
}
