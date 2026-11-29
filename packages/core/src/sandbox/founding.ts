// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Who may make a chat bot found a holon, and which group invitations a bot
// accepts. Founding a holon writes a genesis to the relays under the bot's
// key, so it is off by default: an operator (or a group admin who is a holon
// admin) links groups explicitly. When an operator turns automatic founding
// on, it can still be limited to groups run by allowlisted people and
// capped per day. Pure rules; the UI reads the flags and counts.

/** Why a group was not given a holon automatically. */
export type FoundRefusal = 'disabled' | 'not-allowlisted' | 'rate-limited';

export interface AutoFoundPolicy {
  /** Automatic founding switched on (CHAT_AUTO_CREATE_HOLONS). */
  enabled: boolean;
  /**
   * Transport ids (phone digits, LIDs, ACIs) of people whose groups may get
   * a holon automatically. Empty = anyone's.
   */
  allowlist?: ReadonlySet<string>;
  /** At most this many holons founded automatically per rolling day; 0 or less = no cap. */
  perDay?: number;
}

/** Default daily cap when automatic founding is on. */
export const DEFAULT_AUTO_FOUND_PER_DAY = 5;

/** One rolling day, in ms. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a group the bot just met may get a holon founded for it.
 * `adminIds` are every id of the group's admins (any one allowlisted admin
 * suffices); `foundedLastDay` counts holons this bot founded automatically
 * in the last 24 hours.
 */
export function autoFoundDecision(input: {
  policy: AutoFoundPolicy;
  adminIds: Iterable<string>;
  foundedLastDay: number;
}): { ok: true } | { ok: false; refused: FoundRefusal } {
  const { policy } = input;
  if (!policy.enabled) return { ok: false, refused: 'disabled' };
  const allow = policy.allowlist;
  if (allow && allow.size) {
    let hit = false;
    for (const id of input.adminIds) if (allow.has(String(id).trim())) hit = true;
    if (!hit) return { ok: false, refused: 'not-allowlisted' };
  }
  const cap = policy.perDay ?? DEFAULT_AUTO_FOUND_PER_DAY;
  if (cap > 0 && input.foundedLastDay >= cap) return { ok: false, refused: 'rate-limited' };
  return { ok: true };
}

/** How many holons were founded automatically since `now - DAY_MS`. */
export function foundedSince(bindings: Iterable<{ mode: string; boundAt: number }>, now: number): number {
  let n = 0;
  for (const b of bindings) if (b.mode === 'created' && b.boundAt > now - DAY_MS) n++;
  return n;
}

/** Which group invitations a bot accepts on its own. */
export type InviteMode = 'admins' | 'all' | 'off';

/** Parse an invitation setting: true/all → 'all', false/off → 'off', else 'admins'. */
export function parseInviteMode(raw: string | undefined | null, fallback: InviteMode = 'admins'): InviteMode {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return fallback;
  if (/^(all|any|true|yes|on|1)$/.test(v)) return 'all';
  if (/^(off|none|false|no|0)$/.test(v)) return 'off';
  return 'admins';
}

/**
 * Whether to accept an invitation into a group. By default only when an
 * operator invited the bot, or an operator is already an admin of that
 * group; anyone else's invitation waits for an operator.
 */
export function shouldAcceptInvite(input: {
  mode: InviteMode;
  inviterIsOperator: boolean;
  operatorIsGroupAdmin: boolean;
}): boolean {
  if (input.mode === 'off') return false;
  if (input.mode === 'all') return true;
  return input.inviterIsOperator || input.operatorIsGroupAdmin;
}
