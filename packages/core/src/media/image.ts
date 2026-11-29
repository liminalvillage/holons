// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Images a chat surface may send or accept: which bytes count as a picture,
// how big one may be, which hosts a bot may fetch one from, and where a
// record keeps its picture. Pure rules, shared by every chat UI (Telegram,
// WhatsApp, Signal) so none re-implements the guard.
//
// The host rule is the SSRF guard: a bot only ever downloads from the media
// servers it is configured to upload to (MEDIA_SERVERS) — never from an
// arbitrary URL a model or a member typed.

import { pictureSource } from './picture.js';
import { resolveMediaServers } from './blossom.js';

/** Image types every chat transport can show inline. */
export const CHAT_IMAGE_TYPES: readonly string[] = Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/** Largest image a chat surface sends or re-hosts (WhatsApp caps at 16 MB; Signal higher). */
export const MAX_CHAT_IMAGE_BYTES = 8 * 1024 * 1024;

/** Name an image type from its magic bytes (transports often say octet-stream). */
export function sniffImageType(bytes: Uint8Array, fallback = 'image/jpeg'): string {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57) return 'image/webp';
  return fallback;
}

/**
 * Whether bytes are an image a chat may carry: a known type by magic bytes
 * (the declared type is not trusted) and within the size cap. Returns the
 * sniffed type, or why not.
 */
export function checkChatImage(
  bytes: Uint8Array,
  opts: { maxBytes?: number } = {},
): { ok: true; type: string } | { ok: false; reason: 'empty' | 'too-large' | 'not-an-image' } {
  if (!bytes?.length) return { ok: false, reason: 'empty' };
  if (bytes.length > (opts.maxBytes ?? MAX_CHAT_IMAGE_BYTES)) return { ok: false, reason: 'too-large' };
  const type = sniffImageType(bytes, '');
  return CHAT_IMAGE_TYPES.includes(type) ? { ok: true, type } : { ok: false, reason: 'not-an-image' };
}

/**
 * Whether `url` is served by one of the configured media servers — same
 * scheme, host and port, no credentials. The only URLs a bot may fetch.
 */
export function isMediaServerUrl(url: unknown, servers?: string | string[] | null): boolean {
  if (typeof url !== 'string') return false;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return false;
  return resolveMediaServers(servers ?? undefined).some((s) => {
    try {
      return new URL(s).origin === u.origin;
    } catch {
      return false;
    }
  });
}

/** One picture found on a record. */
export interface RecordPicture {
  /** The stored picture value (URL, data: URI, or Telegram file_id). */
  picture: string;
  /** The record's id, when it has one. */
  id?: string;
  /** The record's title/name, when it has one. */
  title?: string;
}

const MAX_WALK_DEPTH = 6;

/**
 * Every record picture inside a value (a record, a list, a tool result):
 * objects carrying a non-empty `picture` field, de-duplicated by picture.
 * Walks at most `limit` pictures and a few levels deep.
 */
export function recordPictures(value: unknown, limit = 20): RecordPicture[] {
  const out: RecordPicture[] = [];
  const seen = new Set<string>();
  const walk = (v: unknown, depth: number): void => {
    if (out.length >= limit || depth > MAX_WALK_DEPTH || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const item of v) walk(item, depth + 1);
      return;
    }
    const rec = v as Record<string, unknown>;
    const pic = typeof rec.picture === 'string' ? rec.picture.trim() : '';
    if (pic && pictureSource(pic) && !seen.has(pic)) {
      seen.add(pic);
      const title = rec.title ?? rec.name;
      out.push({
        picture: pic,
        ...(rec.id != null ? { id: String(rec.id) } : {}),
        ...(typeof title === 'string' && title ? { title } : {}),
      });
    }
    for (const [k, child] of Object.entries(rec)) if (k !== 'picture') walk(child, depth + 1);
  };
  walk(value, 0);
  return out;
}
