// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Marks instead of words. The assistant shows that it is looking at a
 * message (👀 on it, at once), and when all it would say is "noted" or
 * "done", the mark is the whole answer: 👀 stays when it took in what it was
 * told, ✅ replaces it when it did what was asked. Words come only when
 * there is something to say, and then the mark goes.
 *
 * The rule is the same on every chat app. A transport only brings its way
 * of putting an emoji on a message (`React`). Where it has none, or the
 * emoji could not be put, the mark goes out as a message of one emoji, so a
 * member is never left without an answer.
 */
import type { ChatReply } from './media/reply.js';
import type { Log } from './types.js';

/** What a mark says: the assistant took it in, or did what was asked. */
export type Ack = 'seen' | 'done';

/** The marks as the model writes them and as most apps show them. */
export const ACK_EMOJI: Readonly<Record<Ack, string>> = {
  seen: '👀',
  done: '✅',
};

/** On a message while the assistant works on it. */
export const LOOKING_EMOJI = ACK_EMOJI.seen;

/**
 * Put this emoji on the member's message as the bot's reaction, replacing
 * the one it put before; null takes it off. Throws when it could not.
 */
export type React = (emoji: string | null) => Promise<void>;

/** Other ways a model writes "done" when asked for a mark. */
const DONE = new Set(['✅', '✔', '☑', '👌', '👍']);

/**
 * The mark a reply is, when it is nothing but one: `👀` or `✅` alone
 * (a full stop or a variation selector aside). Any word makes it a reply.
 */
export function parseAck(text: string): Ack | null {
  const t = String(text ?? '')
    .replace(/[\uFE0E\uFE0F\u200D]/g, '')
    .replace(/[\s.!]+/g, '');
  if (t === '👀') return 'seen';
  return DONE.has(t) ? 'done' : null;
}

export interface TurnMarkOptions {
  /** The app's own emoji for a mark, where it cannot show the usual one. */
  emoji?: Partial<Record<Ack, string>>;
  log?: Log;
}

/**
 * The mark on one message, over one turn: `looking()` when the assistant
 * takes it, `settle(reply)` with what it answered, `clear()` when the turn
 * failed. Never throws: a mark that cannot be put is not worth a lost reply.
 */
export class TurnMark {
  private shown: string | null = null;
  private pending: Promise<void> = Promise.resolve();
  private readonly emoji: Record<Ack, string>;

  constructor(
    private readonly react?: React | null,
    private readonly options: TurnMarkOptions = {}
  ) {
    this.emoji = { ...ACK_EMOJI, ...options.emoji };
  }

  /** One reaction call after the other, so the last one asked is the one left. */
  private put(emoji: string | null): Promise<boolean> {
    const react = this.react;
    if (!react) return Promise.resolve(false);
    const done = this.pending.then(async () => {
      if (this.shown === emoji) return true;
      try {
        await react(emoji);
        this.shown = emoji;
        return true;
      } catch (err) {
        this.options.log?.debug('Reaction not placed', { error: String(err) });
        return false;
      }
    });
    this.pending = done.then(() => undefined);
    return done;
  }

  /** The assistant is on it. Does not wait. */
  looking(): void {
    void this.put(LOOKING_EMOJI);
  }

  /** Take the mark off (the turn failed, or it is answered in words). */
  async clear(): Promise<void> {
    await this.put(null);
  }

  /**
   * What is left to send once the mark is set: null when the mark said it
   * all, the reply's pictures alone when it has some, the reply itself when
   * it is in words (the mark goes) or when the mark could not be put (then
   * it is sent as a message of one emoji).
   */
  async settle(reply: ChatReply): Promise<ChatReply | null> {
    if (!reply.ack) {
      void this.clear();
      return reply;
    }
    if (!(await this.put(this.emoji[reply.ack]))) {
      void this.clear();
      return reply;
    }
    return reply.images.length ? { ...reply, text: '' } : null;
  }
}
