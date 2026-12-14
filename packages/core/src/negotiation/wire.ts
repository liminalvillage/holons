// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// On the wire a negotiation message is a NIP-17 DM (`@holons/core/nostr`):
// JSON content, subject `holons/negotiation`. Each message is wrapped twice —
// for the other party and for the sender — so either side rebuilds the whole
// thread from relays alone, on any device. The sender is the seal's, never
// a field of the payload.

import { getPublicKey } from 'nostr-tools/pure';
import { unwrapDirectMessage, wrapDirectMessage } from '../nostr/dm.js';
import type { NostrEventLike } from '../nostr/types.js';
import { parseMessage } from './thread.js';
import { NEGOTIATION_SUBJECT, type NegotiationMessage, type Received } from './types.js';

/** Beyond this a message is refused: it is a conversation, not a document. */
export const MAX_MESSAGE_BYTES = 8 * 1024;

const toBytes = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/** The two kind-1059 wraps to publish for one message: to the other party, and to myself. */
export function wrapNegotiation(senderSecretHex: string, message: NegotiationMessage): NostrEventLike[] {
  const content = JSON.stringify(message);
  if (new TextEncoder().encode(content).length > MAX_MESSAGE_BYTES) throw new Error('negotiation: message too large');
  const self = getPublicKey(toBytes(senderSecretHex));
  return [
    wrapDirectMessage(senderSecretHex, message.to, content, NEGOTIATION_SUBJECT),
    wrapDirectMessage(senderSecretHex, self, content, NEGOTIATION_SUBJECT),
  ];
}

/** A wrap addressed to me, read as a negotiation message; null for anything else. */
export function unwrapNegotiation(wrap: NostrEventLike, mySecretHex: string): Received | null {
  const dm = unwrapDirectMessage(wrap, mySecretHex);
  if (!dm || dm.subject !== NEGOTIATION_SUBJECT) return null;
  if (dm.content.length > MAX_MESSAGE_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(dm.content);
  } catch {
    return null;
  }
  const message = parseMessage(raw);
  return message ? { message, sender: dm.sender.toLowerCase() } : null;
}
