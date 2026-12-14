// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Photos and voice notes members send. The bytes are checked (a real image
 * or audio, under the cap) and hosted on Blossom through `@holons/core/media`'s `uploadBlob`, signed
 * by the bot's key — the WhatsApp/Signal counterpart of the Telegram bot's
 * Pictures.ts. The agent then sees the hosted URL and can put it on a
 * record (`task_update { picture }`) or show it back.
 */
import {
  checkChatAudio,
  checkChatDocument,
  checkChatImage,
  uploadBlob,
  MAX_CHAT_AUDIO_BYTES,
  MAX_CHAT_DOCUMENT_BYTES,
  MAX_CHAT_IMAGE_BYTES,
} from '@holons/core/media';
import type { NostrSigner } from '@holons/core/holosphere';

export interface HostImageOptions {
  signer: NostrSigner | null;
  servers?: string[];
  fetch?: typeof fetch;
  maxBytes?: number;
  timeoutMs?: number;
}

export type HostOutcome =
  | { ok: true; url: string; type: string }
  | { ok: false; reason: string };

export async function hostInboundImage(
  bytes: Uint8Array,
  opts: HostImageOptions
): Promise<HostOutcome> {
  const c = checkChatImage(bytes, {
    maxBytes: opts.maxBytes ?? MAX_CHAT_IMAGE_BYTES,
  });
  return c.ok ? upload(bytes, c.type, opts) : { ok: false, reason: c.reason };
}

/** A voice note, hosted so a task can link to the recording. */
export async function hostInboundAudio(
  bytes: Uint8Array,
  opts: HostImageOptions
): Promise<HostOutcome> {
  const c = checkChatAudio(bytes, {
    maxBytes: opts.maxBytes ?? MAX_CHAT_AUDIO_BYTES,
  });
  return c.ok ? upload(bytes, c.type, opts) : { ok: false, reason: c.reason };
}

/** A document (a PDF), hosted so the agent can put its link on a record or hand it to a tool. */
export async function hostInboundDocument(
  bytes: Uint8Array,
  opts: HostImageOptions
): Promise<HostOutcome> {
  const c = checkChatDocument(bytes, {
    maxBytes: opts.maxBytes ?? MAX_CHAT_DOCUMENT_BYTES,
  });
  return c.ok ? upload(bytes, c.type, opts) : { ok: false, reason: c.reason };
}

async function upload(
  bytes: Uint8Array,
  type: string,
  opts: HostImageOptions
): Promise<HostOutcome> {
  if (!opts.signer) return { ok: false, reason: 'no-signer' };
  const base = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const timed: typeof fetch = (input, init) =>
    base(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  try {
    const blob = await uploadBlob({
      bytes,
      type,
      signer: opts.signer,
      servers: opts.servers,
      fetch: timed,
    });
    return { ok: true, url: blob.url, type };
  } catch (err) {
    return {
      ok: false,
      reason: `upload-failed: ${(err as Error)?.message ?? String(err)}`,
    };
  }
}
