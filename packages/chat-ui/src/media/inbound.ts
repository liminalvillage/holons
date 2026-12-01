// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Photos members send. The bytes are checked (a real image, under the cap)
 * and hosted on Blossom through `@holons/core/media`'s `uploadBlob`, signed
 * by the bot's key — the WhatsApp/Signal counterpart of the Telegram bot's
 * Pictures.ts. The agent then sees the hosted URL and can put it on a
 * record (`task_update { picture }`) or show it back.
 */
import {
  checkChatImage,
  uploadBlob,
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
  if (!c.ok) return { ok: false, reason: c.reason };
  if (!opts.signer) return { ok: false, reason: 'no-signer' };
  const base = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const timed: typeof fetch = (input, init) =>
    base(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  try {
    const blob = await uploadBlob({
      bytes,
      type: c.type,
      signer: opts.signer,
      servers: opts.servers,
      fetch: timed,
    });
    return { ok: true, url: blob.url, type: c.type };
  } catch (err) {
    return {
      ok: false,
      reason: `upload-failed: ${(err as Error)?.message ?? String(err)}`,
    };
  }
}
