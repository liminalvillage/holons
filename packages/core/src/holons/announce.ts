// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Should a chat bot tell the group about this join request?
//
// A bot that answers for a holon in a group chat (WhatsApp, Signal) posts
// each waiting request once, so the admins learn of it. The bot's memory of
// what it posted is a chat notice (`@holons/core/scheduler`, one per asking
// key, carrying the `asked` time of the request it posted); the holon's own
// answer is its `joinrequests` record (requests.ts). Pure.

import { declinesRequest, type JoinRequestRecord } from './requests.js';
import type { JoinRequest } from './types.js';

/** Requests signed longer ago than this are not announced on first sight. */
export const JOIN_ANNOUNCE_LOOKBACK_S = 14 * 24 * 60 * 60;

/** After an answer, a newer ask from the same key waits this long (Telegram's rule). */
export const JOIN_REASK_PAUSE_S = 24 * 60 * 60;

/**
 *   announce  post it now
 *   known     this request (or a newer one from the key) was already posted
 *   answered  the holon already said yes or no to this very request
 *   limited   answered less than a day ago; a re-ask waits out the day
 *   stale     older than the lookback: too old to raise on first sight
 */
export type JoinAnnouncement = 'announce' | 'known' | 'answered' | 'limited' | 'stale';

export interface JoinAnnouncementInput {
  /** Unix seconds of the request this bot last posted for the key (its chat notice), if any. */
  announcedAsked?: number | null;
  /** The holon's record for the key, if read. */
  record?: Pick<JoinRequestRecord, 'status' | 'eventId' | 'asked' | 'at'> | null;
  /** Unix seconds now. */
  nowSec: number;
  lookbackSec?: number;
}

/**
 * One post per request: a newer request from the same key (a re-ask, signed
 * later than the one posted) is posted again; the same or an older one is
 * not. A request the holon already answered is not posted, and a re-ask
 * right after an answer waits a day, as the Telegram bot does.
 */
export function joinAnnouncement(
  request: Pick<JoinRequest, 'eventId' | 'at'>,
  input: JoinAnnouncementInput,
): JoinAnnouncement {
  const { record, announcedAsked, nowSec } = input;
  if (typeof announcedAsked === 'number' && announcedAsked >= request.at) return 'known';
  if (record && record.status !== 'pending') {
    if (record.status === 'declined' ? declinesRequest(record, request) : record.eventId === request.eventId || (record.asked ?? 0) >= request.at)
      return 'answered';
    if (nowSec - (record.at ?? 0) < JOIN_REASK_PAUSE_S) return 'limited';
  }
  if (nowSec - request.at > (input.lookbackSec ?? JOIN_ANNOUNCE_LOOKBACK_S)) return 'stale';
  return 'announce';
}
