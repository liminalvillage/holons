// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Per-group conversation memory. One sliding window per group id, never
 * shared: what is said in one group can never surface in another. Clipped so
 * the replayed history stays small, and forgotten after a TTL.
 *
 * With a directory (CHAT_HISTORY_DIR, a data volume in Docker) each group's
 * window is also kept as one small JSON file, so a restart does not forget
 * the conversation. The file name is a hash of the transport and the group
 * id (no group id or phone number on disk as a name); one file never holds
 * two groups. No database: the windows are tiny and read once per group per
 * process.
 */
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { HistoryMessage } from '@holons/ai-ui';

export const MAX_HISTORY_MESSAGES = 16;
export const MAX_HISTORY_CHARS = 6000;
export const MAX_MESSAGE_CHARS = 800;
/** Default time a message is remembered. */
export const HISTORY_TTL_MS = 48 * 60 * 60 * 1000;

interface Stored extends HistoryMessage {
  /** Epoch ms the message was recorded. */
  at: number;
}

interface HistoryFile {
  v: 1;
  /** Hash of provider + chat id (checked on load, never the id itself). */
  chat: string;
  messages: Stored[];
}

export interface GroupHistoriesOptions {
  /** Persist each group's window here (one JSON file per group). */
  dir?: string | null;
  /** Transport, part of the file key ('whatsapp', 'signal'). */
  namespace?: string;
  /** Forget messages older than this. */
  ttlMs?: number;
  /** Keep at most this many messages per group. */
  maxMessages?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
}

function clip(text: string): string {
  return text.length > MAX_MESSAGE_CHARS
    ? text.slice(0, MAX_MESSAGE_CHARS - 1) + '…'
    : text;
}

export class GroupHistories {
  private readonly windows = new Map<string, Stored[]>();
  private readonly loaded = new Set<string>();
  private readonly dir: string | null;
  private readonly ns: string;
  private readonly ttlMs: number;
  private readonly maxMessages: number;
  private readonly now: () => number;

  constructor(private readonly options: GroupHistoriesOptions = {}) {
    this.dir = options.dir?.trim() || null;
    this.ns = options.namespace ?? 'chat';
    this.ttlMs =
      options.ttlMs && options.ttlMs > 0 ? options.ttlMs : HISTORY_TTL_MS;
    this.maxMessages = Math.max(
      2,
      options.maxMessages && options.maxMessages > 0
        ? Math.floor(options.maxMessages)
        : MAX_HISTORY_MESSAGES
    );
    this.now = options.now ?? Date.now;
    if (this.dir) {
      try {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      } catch (err) {
        options.onError?.(err);
      }
    }
  }

  /** Whether windows survive a restart. */
  get persistent(): boolean {
    return this.dir !== null;
  }

  private key(chatId: string): string {
    return createHash('sha256')
      .update(`${this.ns}\u0000${chatId}`)
      .digest('hex');
  }

  private file(chatId: string): string | null {
    return this.dir
      ? join(this.dir, `${this.key(chatId).slice(0, 40)}.json`)
      : null;
  }

  private fresh(messages: Stored[]): Stored[] {
    const cutoff = this.now() - this.ttlMs;
    const kept = messages.filter(m => m.at > cutoff);
    // A window never starts with an orphaned assistant reply.
    while (kept.length && kept[0].role !== 'user') kept.shift();
    return kept;
  }

  private load(chatId: string): Stored[] {
    if (!this.loaded.has(chatId)) {
      this.loaded.add(chatId);
      const path = this.file(chatId);
      if (path && !this.windows.has(chatId)) {
        try {
          const parsed = JSON.parse(readFileSync(path, 'utf8')) as HistoryFile;
          if (
            parsed?.v === 1 &&
            parsed.chat === this.key(chatId) &&
            Array.isArray(parsed.messages)
          ) {
            this.windows.set(
              chatId,
              parsed.messages.filter(
                m =>
                  (m?.role === 'user' || m?.role === 'assistant') &&
                  typeof m.content === 'string' &&
                  typeof m.at === 'number'
              )
            );
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT')
            this.options.onError?.(err);
        }
      }
    }
    const window = this.fresh(this.windows.get(chatId) ?? []);
    this.windows.set(chatId, window);
    return window;
  }

  private save(chatId: string, messages: Stored[]): void {
    const path = this.file(chatId);
    if (!path) return;
    try {
      const tmp = `${path}.${process.pid}.tmp`;
      const body: HistoryFile = { v: 1, chat: this.key(chatId), messages };
      writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
      renameSync(tmp, path);
    } catch (err) {
      this.options.onError?.(err);
    }
  }

  /** A copy of the group's window (oldest first), expired messages dropped. */
  get(chatId: string): HistoryMessage[] {
    return this.load(chatId).map(({ role, content }) => ({ role, content }));
  }

  /** Append one exchange and trim oldest-first to the caps. */
  record(chatId: string, user: string, assistant: string): void {
    const at = this.now();
    const next = [...this.load(chatId)];
    next.push({ role: 'user', content: clip(user), at });
    if (assistant.trim())
      next.push({ role: 'assistant', content: clip(assistant), at });
    let total = next.reduce((n, m) => n + m.content.length, 0);
    while (
      next.length > 2 &&
      (next.length > this.maxMessages || total > MAX_HISTORY_CHARS)
    ) {
      total -= next[0].content.length;
      next.shift();
    }
    while (next.length && next[0].role !== 'user') next.shift();
    this.windows.set(chatId, next);
    this.save(chatId, next);
  }

  /** Forget a group (left, or rebound to another holon), on disk too. */
  clear(chatId: string): void {
    this.windows.delete(chatId);
    this.loaded.add(chatId);
    const path = this.file(chatId);
    if (path) {
      try {
        rmSync(path, { force: true });
      } catch (err) {
        this.options.onError?.(err);
      }
    }
  }
}
