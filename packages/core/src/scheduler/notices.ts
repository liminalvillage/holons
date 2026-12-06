// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/scheduler — what a chat bot already announced in a holon.
//
// A bot that posts on its own (a task starting, a join request) must post
// each thing once: not again after a restart, and not twice when a second
// bot answers for the same holon. The memory lives in the holon, in the
// `chatnotices` lens — one small record per announcement — not in a
// process. The bot writes the record BEFORE it posts, so an announcement is
// made at most once.

import type { SchedulerDB } from './types.js';

export const CHAT_NOTICES_LENS = 'chatnotices';

export type ChatNoticeKind = 'start' | 'join';

/** One announcement a bot made in a holon's chat. */
export interface ChatNotice {
  id: string;
  kind: ChatNoticeKind;
  /** ISO time it was announced. */
  at: string;
  /** The announcing bot's pubkey, when known. */
  by?: string;
  /** What it was about: a quest id, an asking key. */
  ref?: string;
  /** `start`: the occurrence's start as the quest spells it. */
  when?: string;
  /** `join`: unix seconds the announced request was signed. */
  asked?: number;
  [key: string]: unknown;
}

/** Start notices older than this are dropped: no window reaches that far back. */
export const START_NOTICE_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const safe = (s: string): string => String(s).replace(/[^0-9A-Za-z_-]/g, '');

/** The notice id of one occurrence of a quest starting. */
export function startNoticeId(questId: string | number, when: string): string {
  return `start_${safe(String(questId))}_${safe(when)}`;
}

/** The notice id of a key's join request (one per key; `asked` tells re-asks apart). */
export function joinNoticeId(pubkey: string): string {
  return `join_${safe(pubkey.toLowerCase())}`;
}

/** Read-normalise a stored notice. */
export function isChatNotice(raw: unknown): raw is ChatNotice {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    (r.kind === 'start' || r.kind === 'join') &&
    typeof r.at === 'string' &&
    r._deleted !== true
  );
}

/**
 * Start notices too old to matter (older than `keepMs`): safe to delete,
 * since no announcement window reaches back that far. Join notices are kept:
 * they answer "was this request announced" for as long as it waits. Pure.
 */
export function staleNotices(
  notices: readonly ChatNotice[],
  nowMs: number,
  keepMs: number = START_NOTICE_KEEP_MS
): string[] {
  return notices
    .filter(n => n.kind === 'start' && nowMs - Date.parse(n.at) > keepMs)
    .map(n => n.id);
}

/** A holon's notices by id. */
export async function listChatNotices(
  db: Pick<SchedulerDB, 'getAll'>,
  holonId: string
): Promise<Map<string, ChatNotice>> {
  const list = ((await db.getAll(String(holonId), CHAT_NOTICES_LENS)) ??
    []) as unknown[];
  const out = new Map<string, ChatNotice>();
  for (const r of list) if (isChatNotice(r)) out.set(r.id, r);
  return out;
}

/** Record an announcement. */
export async function saveChatNotice(
  db: Pick<SchedulerDB, 'put'>,
  holonId: string,
  notice: ChatNotice
): Promise<void> {
  await db.put(String(holonId), CHAT_NOTICES_LENS, notice);
}

/** Forget an announcement (pruning). */
export async function deleteChatNotice(
  db: Pick<SchedulerDB, 'delete'>,
  holonId: string,
  id: string
): Promise<void> {
  await db.delete(String(holonId), CHAT_NOTICES_LENS, id);
}
