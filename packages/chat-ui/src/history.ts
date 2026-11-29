// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Per-group conversation memory. One sliding window per group id, never
 * shared: what is said in one group can never surface in another. Kept in
 * memory only (a restart forgets), clipped so the replayed history stays
 * small.
 */
import type { HistoryMessage } from '@holons/ai-ui';

export const MAX_HISTORY_MESSAGES = 16;
export const MAX_HISTORY_CHARS = 6000;
export const MAX_MESSAGE_CHARS = 800;

function clip(text: string): string {
  return text.length > MAX_MESSAGE_CHARS
    ? text.slice(0, MAX_MESSAGE_CHARS - 1) + '…'
    : text;
}

export class GroupHistories {
  private readonly windows = new Map<string, HistoryMessage[]>();

  /** A copy of the group's window (oldest first). */
  get(chatId: string): HistoryMessage[] {
    return [...(this.windows.get(chatId) ?? [])];
  }

  /** Append one exchange and trim oldest-first to the caps. */
  record(chatId: string, user: string, assistant: string): void {
    const next = this.get(chatId);
    next.push({ role: 'user', content: clip(user) });
    if (assistant.trim())
      next.push({ role: 'assistant', content: clip(assistant) });
    let total = next.reduce((n, m) => n + m.content.length, 0);
    while (
      next.length > 2 &&
      (next.length > MAX_HISTORY_MESSAGES || total > MAX_HISTORY_CHARS)
    ) {
      total -= next[0].content.length;
      next.shift();
    }
    this.windows.set(chatId, next);
  }

  /** Forget a group (left, or rebound to another holon). */
  clear(chatId: string): void {
    this.windows.delete(chatId);
  }
}
