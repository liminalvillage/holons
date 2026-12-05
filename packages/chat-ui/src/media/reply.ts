// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The reply model every chat bot renders: text plus image attachments. A
 * transport turns it into its own messages (WhatsApp image messages, Signal
 * attachments); nothing here knows which.
 */

/** An image the agent's reply carries, before it is resolved to bytes. */
export type ReplyImage =
  /** A hosted picture (Blossom or another media server). */
  | { kind: 'url'; url: string; caption?: string }
  /** A picture stored inline on a record (legacy data: URI). */
  | { kind: 'inline'; dataUri: string; caption?: string }
  /** Rendered in-process (a QR code, a chart). */
  | { kind: 'bytes'; bytes: Uint8Array; type: string; caption?: string };

/** What one agent turn answers. */
export interface ChatReply {
  text: string;
  images: ReplyImage[];
  /**
   * The first image is the card of this task: a transport remembers the
   * sent message, so a reply to it is about that task.
   */
  cardOf?: string;
}

/** An image ready to send: checked bytes and their sniffed type. */
export interface ResolvedImage {
  bytes: Uint8Array;
  type: string;
  caption?: string;
}

/** At most this many images go out with one reply. */
export const MAX_REPLY_IMAGES = 4;

/** A text-only reply. */
export function textReply(text: string): ChatReply {
  return { text, images: [] };
}
