// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Pre-publish size guard. strfry (our relay) silently drops events larger
// than 64 KiB, so an oversized write used to vanish: it succeeded locally and
// never reached the wire. The guard turns that into an explicit, early error.
//
// Two layers:
//   - `assertRecordFitsEvent` runs BEFORE `holosphere.put` (wired into
//     `writeWithIdentity`) on the record about to be written, with headroom
//     for the signed envelope (tags, id, sig, pubkey).
//   - the transport (packages/holosphere/relay-transport.js) re-checks the
//     real serialized event right before publish as a hard backstop.

/** Relay maximum event size (bytes of the serialized event JSON). */
export const MAX_EVENT_BYTES = 64 * 1024;

/** Envelope headroom: id/pubkey/sig/kind/tags around the record content. */
export const EVENT_ENVELOPE_OVERHEAD = 1024;

export class EventTooLargeError extends Error {
  constructor(
    readonly size: number,
    readonly limit: number = MAX_EVENT_BYTES,
    readonly where?: string,
  ) {
    super(
      `Record too large to publish${where ? ` (${where})` : ''}: ${size} bytes, relay limit is ${limit}. ` +
        'Shorten the text, or move images/attachments to Blossom and store only the URL.',
    );
    this.name = 'EventTooLargeError';
  }
}

const encoder = new TextEncoder();

/** UTF-8 byte length of a value's JSON form. */
export function jsonByteSize(value: unknown): number {
  return encoder.encode(JSON.stringify(value) ?? '').byteLength;
}

/** Throw {@link EventTooLargeError} when a serialized event exceeds the limit. */
export function assertEventSize(event: unknown, limit: number = MAX_EVENT_BYTES): void {
  const size = jsonByteSize(event);
  if (size > limit) throw new EventTooLargeError(size, limit);
}

/**
 * Throw when `record` cannot fit in an event once wrapped in its envelope.
 * `where` (e.g. `holon/lens`) is added to the message.
 */
export function assertRecordFitsEvent(record: unknown, where?: string, limit: number = MAX_EVENT_BYTES): void {
  const size = jsonByteSize(record) + EVENT_ENVELOPE_OVERHEAD;
  if (size > limit) throw new EventTooLargeError(size, limit, where);
}
