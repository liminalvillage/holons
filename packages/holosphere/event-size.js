// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The relay's event size ceiling. strfry drops events over 64 KiB silently,
// so a write that would produce one must fail loudly BEFORE the local store
// or the outbox take it. The friendly pre-check on the record lives in
// @holons/core/holosphere (assertRecordFitsEvent); this is the backstop on
// the signed event itself.

/** strfry's default maximum event size, in bytes. */
export const MAX_EVENT_BYTES = 64 * 1024;

/** Byte size of a Nostr event as it goes on the wire. */
export function eventByteSize(event) {
    return new TextEncoder().encode(JSON.stringify(event)).byteLength;
}

/** Throw an `EventTooLargeError` when `event` would exceed the relay limit. */
export function assertEventFits(event, where = '') {
    if (!event) return;
    const size = eventByteSize(event);
    if (size <= MAX_EVENT_BYTES) return;
    const err = new Error(
        `Record too large to publish${where ? ` (${where})` : ''}: ${size} bytes, relay limit is ${MAX_EVENT_BYTES}. ` +
        'Shorten the text, or move images/attachments to Blossom and store only the URL.'
    );
    err.name = 'EventTooLargeError';
    err.size = size;
    throw err;
}
