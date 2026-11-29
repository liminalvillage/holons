// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A chat's roster as holon membership. The people in the chat are the
// holon's members; the chat's admins are its admins. Only a current
// participant may act in the chat's sandbox. The UI normalizes transport ids
// (JIDs, LIDs, phone numbers) into the plain strings these rules compare.

import type { Role } from '../protocol/index.js';
import type { BindingMode } from './binding.js';

export interface ChatParticipant {
  /** The participant's canonical id (what their member key derives from). */
  id: string;
  /** Other ids the transport may address them by (phone vs. LID, say). */
  aliases?: string[];
  /** Display name, when the transport gives one. */
  name?: string;
  /** Chat admin (WhatsApp admin or superadmin). */
  admin?: boolean;
}

/** Holon role for a chat participant: chat admins are holon admins. */
export function rosterRole(p: Pick<ChatParticipant, 'admin'>): Role {
  return p.admin ? 'admin' : 'member';
}

function idsOf(p: ChatParticipant): string[] {
  return [p.id, ...(p.aliases ?? [])].map((s) => String(s ?? '').trim()).filter(Boolean);
}

/**
 * The participant a sender is, or null when the sender is not (or no longer)
 * in the chat. Any of the sender's ids may match any of the participant's.
 */
export function findParticipant(participants: ChatParticipant[], senderIds: Array<string | null | undefined>): ChatParticipant | null {
  const wanted = new Set(senderIds.map((s) => String(s ?? '').trim()).filter(Boolean));
  if (!wanted.size) return null;
  for (const p of participants) if (idsOf(p).some((id) => wanted.has(id))) return p;
  return null;
}

/**
 * The membership the chat implies: member key → role, for every participant
 * whose key can be derived. `exclude` drops keys that must keep their seat
 * as-is (the bot's own key, the genesis admin).
 */
export function desiredRoster(
  participants: ChatParticipant[],
  keyOf: (p: ChatParticipant) => string | null,
  exclude: Iterable<string> = [],
): Map<string, Role> {
  const skip = new Set([...exclude].map((k) => k.toLowerCase()));
  const out = new Map<string, Role>();
  for (const p of participants) {
    const key = keyOf(p)?.toLowerCase();
    if (!key || skip.has(key)) continue;
    // Two ids for one person resolve to one key; admin wins.
    if (out.get(key) !== 'admin') out.set(key, rosterRole(p));
  }
  return out;
}

/**
 * How a chat's roster is written into its holon's signed member log.
 *
 * - Never pruned wholesale: a holon also has members from other surfaces
 *   (the dashboard, a kiosk), and a cold or partial roster read must never
 *   unseat them. A participant who leaves is removed one by one.
 * - Founded only for a holon the bot created for this chat; a linked holon
 *   belongs to someone else's log — the bot only adds, never plants a
 *   genesis there.
 */
export function rosterSyncOptions(mode: BindingMode): { prune: false; founding: boolean } {
  return { prune: false, founding: mode === 'created' };
}

/** One person's old member key and the stable key that replaces it. */
export interface KeyMigration {
  from: string;
  to: string;
}

/**
 * Seat changes that move people from an old member key to their stable one
 * (WhatsApp: a key derived from the phone number → the key derived from the
 * LID). Run once per person; idempotent, because a moved key is no longer
 * seated:
 *
 * - `from` seated, `to` not: seat `to` with `from`'s role, then unseat `from`.
 * - both seated: keep `to` (raised to admin if `from` was admin), unseat `from`.
 * - `from` not seated: nothing to do.
 *
 * Keys in `exclude` (the bot, the genesis admin) are never touched.
 */
export function planKeyMigration(
  seated: ReadonlyMap<string, Role>,
  migrations: Iterable<KeyMigration>,
  exclude: Iterable<string> = [],
): { seat: Map<string, Role>; unseat: string[] } {
  const skip = new Set([...exclude].map((k) => k.toLowerCase()));
  const lower = new Map<string, Role>();
  for (const [k, r] of seated) lower.set(k.toLowerCase(), r);
  const seat = new Map<string, Role>();
  const unseat: string[] = [];
  for (const m of migrations) {
    const from = String(m.from ?? '').toLowerCase();
    const to = String(m.to ?? '').toLowerCase();
    if (!from || !to || from === to || skip.has(from) || skip.has(to)) continue;
    const old = lower.get(from);
    if (!old) continue;
    const current = seat.get(to) ?? lower.get(to);
    const role: Role = old === 'admin' || current === 'admin' ? 'admin' : 'member';
    if (current !== role) seat.set(to, role);
    if (!unseat.includes(from)) unseat.push(from);
  }
  return { seat, unseat };
}
