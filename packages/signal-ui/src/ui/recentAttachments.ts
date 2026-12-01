// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Photos recently posted in each group, so "@bot add this picture to the
 * task" works as a REPLY to a photo: Signal's quote carries only a
 * thumbnail, but it names the quoted message (author + timestamp), and the
 * full attachment is still in signal-cli's store under its id. Only the
 * attachment ids are kept — never bytes — per group, for a few minutes
 * (CHAT_ATTACHMENT_CACHE_MINUTES), and never looked up across groups.
 */
import type { Attachment } from '../transport/envelope.js';

interface Entry {
  author: string;
  timestamp: number;
  attachments: Attachment[];
  seenAt: number;
}

/** Messages with photos remembered per group, at most. */
export const MAX_PER_GROUP = 50;

export class RecentAttachments {
  private readonly groups = new Map<string, Entry[]>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now
  ) {}

  /** Remember a group message's photos. */
  remember(
    groupId: string,
    author: string,
    timestamp: number,
    attachments: Attachment[]
  ): void {
    if (this.ttlMs <= 0 || !attachments.length || !timestamp) return;
    const list = this.prune(groupId);
    list.push({ author, timestamp, attachments, seenAt: this.now() });
    while (list.length > MAX_PER_GROUP) list.shift();
    this.groups.set(groupId, list);
  }

  /** The photos of the quoted message in this group, when still remembered. */
  find(
    groupId: string,
    quote: { authorUuid: string | null; timestamp: number | null }
  ): Attachment[] {
    if (!quote.timestamp) return [];
    const hit = this.prune(groupId).find(
      e =>
        e.timestamp === quote.timestamp &&
        (!quote.authorUuid || e.author === quote.authorUuid)
    );
    return hit ? [...hit.attachments] : [];
  }

  private prune(groupId: string): Entry[] {
    const cutoff = this.now() - this.ttlMs;
    const list = (this.groups.get(groupId) ?? []).filter(
      e => e.seenAt > cutoff
    );
    if (list.length) this.groups.set(groupId, list);
    else this.groups.delete(groupId);
    return list;
  }

  forget(groupId: string): void {
    this.groups.delete(groupId);
  }
}
