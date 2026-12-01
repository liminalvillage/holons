// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A join request as a task on an admin's own board.
//
// A holon with no chat of its own (founded from a screen) has nowhere to
// say "someone is asking to be linked". Its admins do have a place they
// look at every day: their own holon. So whoever answers for the holon
// deals each admin one ordinary card there — "Link Kamala to Solstice" —
// and closes it once the person is linked. It is a reminder, not the
// decision: the seat is still given in the holon itself, by an admin's key
// (`approveJoin`); ticking the card by hand only puts it away.
//
// The card's id is one per holon and asking key, so dealing is idempotent
// from any surface and a newer ask from the same key never deals a second:
// a card open, ticked or deleted is not dealt again.
//
// The card is a reminder, so it is no economic event: the ledger
// (`@holons/core/rea`) and the completion credits leave out any quest
// carrying `joinReview`.

import type { HoloSphere } from 'holosphere';
import { applyTaskCompletion } from '../tasks/completion.js';
import { createTask } from '../tasks/creation.js';
import type { Quest } from '../tasks/types.js';
import type { JoinRequest } from './index.js';

// The card (and the message beside it) carries a one-shot link: the
// holon's board with `?link=<asking key>`. It holds no authority of its
// own — whoever opens it must be an admin there, and their key signs the
// seat — it only brings them straight to "Link Kamala?". Used once, the
// key is linked and the link has nothing left to do.

/** The query parameter naming the key an admin is asked to link. */
export const JOIN_LINK_PARAM = 'link';

/** The one-shot link: `<board>/<holon>?link=<key>`. */
export function joinLinkUrl(board: string, holon: string, pubkey: string): string {
  return `${String(board).replace(/\/+$/, '')}/${encodeURIComponent(holon)}?${JOIN_LINK_PARAM}=${String(pubkey).toLowerCase()}`;
}

/** The key a one-shot link names (64 hex, lower case), or null. */
export function parseJoinLink(search: string | null | undefined): string | null {
  const v = new URLSearchParams(search ?? '').get(JOIN_LINK_PARAM)?.trim().toLowerCase();
  return v && /^[0-9a-f]{64}$/.test(v) ? v : null;
}

/** The lens the review cards live in: the admin's ordinary tasks. */
export const JOIN_REVIEW_LENS = 'quests';

/** What tags a card as the review of one key's ask to one holon. */
export interface JoinReviewTag {
  holon: string;
  pubkey: string;
  /** The request it was dealt for. */
  eventId: string;
}

/** The card's id in an admin's holon: one per holon and asking key. */
export function joinReviewId(holon: string, pubkey: string): string {
  return `joinreview-${String(holon).replace(/[^A-Za-z0-9_-]/g, '_')}-${String(pubkey).toLowerCase().slice(0, 16)}`;
}

export interface JoinReviewOptions {
  /** The card's title, in the admin's language (default: English). */
  title?: string;
  description?: string;
  /** Where the admin answers: the holon's board. */
  link?: string;
  /** The applicant's name, for the default title. */
  name?: string;
  holonName?: string;
  now?: number;
}

/** A Telegram id is a number on the wire; a key stays a string. */
const person = (home: string): string | number => (/^\d{1,20}$/.test(home) ? Number(home) : home);

/** The review card for `home` (an admin's own holon), as a record. Pure. */
export function joinReviewCard(holon: string, home: string, request: Pick<JoinRequest, 'pubkey' | 'eventId'>, opts: JoinReviewOptions = {}): Quest {
  const holonName = opts.holonName || holon;
  const title = opts.title || `Link ${opts.name || 'a newcomer'} to ${holonName}`;
  const base = createTask({ holonId: home, initiator: { id: holon, ...(opts.holonName ? { username: opts.holonName } : {}) }, title, now: opts.now });
  const tag: JoinReviewTag = { holon, pubkey: request.pubkey.toLowerCase(), eventId: request.eventId };
  return {
    ...base,
    id: joinReviewId(holon, request.pubkey),
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.link ? { link: opts.link } : {}),
    category: 'membership',
    participants: [{ id: person(home) }],
    joinReview: tag,
  };
}

/** Where an admin's card for one key stands. */
type CardState = { at: 'absent' } | { at: 'deleted' } | { at: 'live'; card: Quest };

/**
 * The card as stored, tombstone included — a deleted card is one the admin
 * put away, not one that was never dealt. A failed read throws: "could not
 * read" is never taken for "absent".
 */
async function cardState(hs: HoloSphere, home: string, id: string): Promise<CardState> {
  const rec = await hs.get(home, JOIN_REVIEW_LENS, id, null, { includeDeleted: true });
  if (!rec || typeof rec !== 'object') return { at: 'absent' };
  if ((rec as { _deleted?: boolean })._deleted === true) return { at: 'deleted' };
  return { at: 'live', card: rec as Quest };
}

/** What `dealJoinReview` did: wrote the card, or found one open, or one put away. */
export type JoinReviewDeal = 'dealt' | 'open' | 'closed';

/**
 * Deal the review card into an admin's holon unless it already holds one
 * for this key: `'open'` when it is still on their board, `'closed'` when
 * it was ticked or deleted (not asked again). Writes only on `'dealt'`; a
 * failed read throws and writes nothing. Only a key that counts in that
 * holon should deal — the caller checks (`writeAcceptance`).
 */
export async function dealJoinReview(hs: HoloSphere, holon: string, home: string, request: Pick<JoinRequest, 'pubkey' | 'eventId'>, opts: JoinReviewOptions = {}): Promise<JoinReviewDeal> {
  const card = joinReviewCard(holon, home, request, opts);
  const cur = await cardState(hs, home, String(card.id));
  if (cur.at === 'deleted') return 'closed';
  if (cur.at === 'live') return cur.card.status === 'completed' ? 'closed' : 'open';
  await hs.put(home, JOIN_REVIEW_LENS, card);
  return 'dealt';
}

/**
 * The ask was answered (the key is linked): close the admin's card. True
 * when this call completed it; false when there is none, it was already
 * closed or deleted, or it cannot be completed. A failed read throws.
 */
export async function settleJoinReview(hs: HoloSphere, holon: string, home: string, pubkey: string, opts: { now?: string } = {}): Promise<boolean> {
  const state = await cardState(hs, home, joinReviewId(holon, pubkey));
  if (state.at !== 'live') return false;
  const cur = state.card;
  const done = applyTaskCompletion(cur, person(home), { now: opts.now });
  if (!done.ok) return false;
  await hs.put(home, JOIN_REVIEW_LENS, done.task);
  return true;
}
