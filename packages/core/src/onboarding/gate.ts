// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// What a holon's page shows the person looking at it: its board, its front
// page (the DNA), the walk before asking to join, or their onboarding. One
// rule for every surface that has a board (the kiosk today), pure.

/** The page segments that are not tabs: `/<holon>/dna`, `/<holon>/apply`, `/<holon>/onboarding`. */
export const JOIN_PAGES = ['dna', 'apply', 'onboarding'] as const;

export type JoinPage = (typeof JOIN_PAGES)[number];

/** A URL segment as a join page (any case), or null when it names none. */
export function joinPageOf(segment: unknown): JoinPage | null {
  const s = typeof segment === 'string' ? segment.trim().toLowerCase() : '';
  return (JOIN_PAGES as readonly string[]).includes(s) ? (s as JoinPage) : null;
}

export type JoinGate = 'board' | 'front' | 'apply' | 'onboarding';

export interface JoinGateInput {
  /** The page the URL names, if any. */
  explicit?: JoinPage | null;
  /** The logged-in key on this screen; none on a wall display nobody logged into. */
  sessionKey?: string | null;
  /** That key's standing in the holon (`writeAcceptance`). */
  standing?: 'accepted' | 'held' | 'open' | null;
  /** That key has a request in, waiting (its `joinrequests` record is pending). */
  pending?: boolean;
  /** What the holon has to show a newcomer: genes (a DNA), an onboarding switched on. */
  front?: { genes: boolean; onboarding: boolean } | null;
  /**
   * The holon was founded from a screen (a `holon_…` id, no Telegram group):
   * its front page is the one place a key that is not linked can ask from.
   */
  keyed?: boolean;
}

/**
 * The page to show:
 *   • `/dna` → the front page and `/apply` → the walk, for anyone, logged in or not;
 *   • `/onboarding` → the onboarding while the key is not linked;
 *   • nobody logged in → the board (a wall display keeps its board);
 *   • a linked key → the board;
 *   • a key with a request in → its onboarding;
 *   • a key not linked to a holon that has a DNA or an onboarding → the front page;
 *   • a key not linked to a holon founded from a screen → its front page too,
 *     even with no DNA written: the bare board would give them no way to ask;
 *   • anything else → the board.
 */
export function joinGate(input: JoinGateInput): JoinGate {
  if (input.explicit === 'dna') return 'front';
  if (input.explicit === 'apply') return 'apply';
  const linked = input.standing === 'accepted';
  if (input.explicit === 'onboarding') return linked ? 'board' : 'onboarding';
  if (!input.sessionKey || linked) return 'board';
  if (input.pending) return 'onboarding';
  if (input.front?.genes || input.front?.onboarding) return 'front';
  if (input.keyed && input.standing === 'held') return 'front';
  return 'board';
}
