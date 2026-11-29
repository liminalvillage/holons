// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Turning reply images into bytes a transport can send — behind the media
 * guard. A hosted picture is fetched only from a configured media server
 * (`isMediaServerUrl`, MEDIA_SERVERS), without following redirects, with a
 * timeout and a size cap; the bytes must sniff as an image. Whatever fails
 * falls back to text: a hosted picture becomes a link under the reply.
 */
import {
  checkChatImage,
  isMediaServerUrl,
  MAX_CHAT_IMAGE_BYTES,
} from '@holons/core/media';
import {
  MAX_REPLY_IMAGES,
  type ChatReply,
  type ReplyImage,
  type ResolvedImage,
} from './reply.js';

export interface MediaFetchOptions {
  /** MEDIA_SERVERS (comma list or array); the default Holons server when empty. */
  servers?: string | string[] | null;
  fetch?: typeof fetch;
  maxBytes?: number;
  timeoutMs?: number;
}

export type ResolveOutcome =
  | { ok: true; image: ResolvedImage }
  | { ok: false; reason: string; link?: string };

/** Read a response body, giving up past `max` bytes. */
async function readCapped(
  res: Response,
  max: number
): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) return null;
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.length > max ? null : buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function decodeDataUri(uri: string): Uint8Array | null {
  const m = /^data:[^;,]*(;base64)?,(.*)$/is.exec(uri.trim());
  if (!m || !m[1]) return null;
  try {
    return new Uint8Array(Buffer.from(m[2], 'base64'));
  } catch {
    return null;
  }
}

function checked(
  bytes: Uint8Array | null,
  max: number,
  caption?: string
): ResolveOutcome {
  if (!bytes) return { ok: false, reason: 'too-large' };
  const c = checkChatImage(bytes, { maxBytes: max });
  if (!c.ok) return { ok: false, reason: c.reason };
  return {
    ok: true,
    image: { bytes, type: c.type, ...(caption ? { caption } : {}) },
  };
}

export async function resolveReplyImage(
  img: ReplyImage,
  opts: MediaFetchOptions = {}
): Promise<ResolveOutcome> {
  const max = opts.maxBytes ?? MAX_CHAT_IMAGE_BYTES;
  if (img.kind === 'bytes') return checked(img.bytes, max, img.caption);
  if (img.kind === 'inline')
    return checked(decodeDataUri(img.dataUri), max, img.caption);
  const link = img.url;
  if (!isMediaServerUrl(img.url, opts.servers))
    return { ok: false, reason: 'host-not-allowed', link };
  try {
    const res = await (opts.fetch ?? fetch)(img.url, {
      redirect: 'error',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
    if (!res.ok) return { ok: false, reason: `http-${res.status}`, link };
    const out = checked(await readCapped(res, max), max, img.caption);
    return out.ok ? out : { ...out, link };
  } catch (err) {
    return {
      ok: false,
      reason: `fetch-failed: ${(err as Error)?.message ?? String(err)}`,
      link,
    };
  }
}

/**
 * Resolve every image of a reply. Images that cannot be sent are dropped;
 * a hosted one leaves its link appended to the text, so nothing is lost.
 */
export async function resolveReply(
  reply: ChatReply,
  opts: MediaFetchOptions & { onFailure?: (reason: string) => void } = {}
): Promise<{ text: string; images: ResolvedImage[] }> {
  const images: ResolvedImage[] = [];
  const links: string[] = [];
  for (const img of reply.images.slice(0, MAX_REPLY_IMAGES)) {
    const r = await resolveReplyImage(img, opts);
    if (r.ok) images.push(r.image);
    else {
      opts.onFailure?.(r.reason);
      if (r.link && !reply.text.includes(r.link)) links.push(r.link);
    }
  }
  const text = links.length
    ? `${reply.text}${reply.text ? '\n\n' : ''}${links.map(l => `🖼 ${l}`).join('\n')}`
    : reply.text;
  return { text, images };
}
