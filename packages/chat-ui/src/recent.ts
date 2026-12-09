// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * What members said to each other in a group without addressing the bot —
 * the recent conversation a mention usually points at ("@Holons" right after
 * "someone should fix the gate tomorrow").
 *
 * Memory only, never on disk: one small window per group, never shared
 * between groups, forgotten after a few hours. It reaches the model only on a
 * turn that addresses the bot in that same group.
 */

export const MAX_RECENT_MESSAGES = 20;
export const MAX_RECENT_CHARS = 400;
/** How long an overheard message can still give a mention its meaning. */
export const RECENT_TTL_MS = 3 * 60 * 60 * 1000;

export interface RecentMessage {
  /** The sender's display name, when known. */
  from?: string;
  text: string;
  /** Epoch ms it arrived. */
  at: number;
}

export interface RecentChatterOptions {
  maxMessages?: number;
  ttlMs?: number;
  now?: () => number;
}

export class RecentChatter {
  private readonly windows = new Map<string, RecentMessage[]>();
  private readonly max: number;
  private readonly ttl: number;
  private readonly now: () => number;

  constructor(opts: RecentChatterOptions = {}) {
    this.max = opts.maxMessages ?? MAX_RECENT_MESSAGES;
    this.ttl = opts.ttlMs ?? RECENT_TTL_MS;
    this.now = opts.now ?? Date.now;
  }

  /** Keep a message members exchanged in `chatId`. Empty text is ignored. */
  record(chatId: string, text: string, from?: string): void {
    const clean = text.trim();
    if (!chatId || !clean) return;
    const at = this.now();
    const window = this.fresh(chatId, at);
    window.push({
      ...(from ? { from } : {}),
      text:
        clean.length > MAX_RECENT_CHARS
          ? clean.slice(0, MAX_RECENT_CHARS - 1) + '…'
          : clean,
      at,
    });
    if (window.length > this.max) window.splice(0, window.length - this.max);
    this.windows.set(chatId, window);
  }

  /** The group's recent messages, oldest first (a copy). */
  get(chatId: string): RecentMessage[] {
    const window = this.fresh(chatId, this.now());
    if (window.length) this.windows.set(chatId, window);
    else this.windows.delete(chatId);
    return window.slice();
  }

  clear(chatId: string): void {
    this.windows.delete(chatId);
  }

  private fresh(chatId: string, now: number): RecentMessage[] {
    return (this.windows.get(chatId) ?? []).filter(m => now - m.at < this.ttl);
  }
}
