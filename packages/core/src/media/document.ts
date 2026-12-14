// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Which documents a chat bot may host for a holon: the document counterpart
// of the chat image and audio rules. Bytes are sniffed, never trusted from
// the declared mime type or the file's name. PDF only: a format that is one
// self-describing file, read the same everywhere.

/** Document types a chat bot hosts. */
export const CHAT_DOCUMENT_TYPES: readonly string[] = Object.freeze(['application/pdf']);

/** Largest document a chat bot hosts (16 MiB, the cap of the audio it already takes). */
export const MAX_CHAT_DOCUMENT_BYTES = 16 * 1024 * 1024;

/** The document type of `bytes` from their magic number, or `fallback`. */
export function sniffDocumentType(bytes: Uint8Array, fallback = ''): string {
  if (!bytes?.length) return fallback;
  // "%PDF-" opens the file; a few producers put a byte-order mark or blank bytes before it.
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  return /^(?:\xef\xbb\xbf)?\s{0,4}%PDF-/.test(head) ? 'application/pdf' : fallback;
}

/** Whether `bytes` are a document a chat bot may host, and its sniffed type. */
export function checkChatDocument(
  bytes: Uint8Array,
  opts: { maxBytes?: number } = {},
): { ok: true; type: string } | { ok: false; reason: 'empty' | 'too-large' | 'not-a-document' } {
  if (!bytes?.length) return { ok: false, reason: 'empty' };
  if (bytes.length > (opts.maxBytes ?? MAX_CHAT_DOCUMENT_BYTES)) return { ok: false, reason: 'too-large' };
  const type = sniffDocumentType(bytes);
  return CHAT_DOCUMENT_TYPES.includes(type) ? { ok: true, type } : { ok: false, reason: 'not-a-document' };
}
