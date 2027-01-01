// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Photos the model can look at. A member's photo is hosted (inbound.ts) so
 * a record can keep it; here the same bytes are shaped for the model, so it
 * can read what is on it — the writing on a card, the books on a shelf. What
 * the model may be handed: a type it reads, within the size one request
 * takes, a few per message.
 */
import type { PromptImage } from '@holons/ai-ui';
import { checkChatImage } from '@holons/core/media';
import type { InboundPicture } from '../agent.js';
import type { HostOutcome } from './inbound.js';

/** Raw bytes a provider takes for one image (5 MB once base64-encoded). */
export const MAX_VISION_BYTES = 3_500_000;
/** Pictures of one message the model is shown. */
export const MAX_VISION_IMAGES = 4;

const VISION_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/** The photo as the model takes it, or null when it cannot be shown one. */
export function promptImage(
  bytes: Uint8Array,
  type: string
): PromptImage | null {
  const mediaType = String(type ?? '').toLowerCase();
  if (!VISION_TYPES.includes(mediaType)) return null;
  if (!bytes?.length || bytes.length > MAX_VISION_BYTES) return null;
  return {
    mediaType: mediaType as PromptImage['mediaType'],
    data: Buffer.from(bytes).toString('base64'),
  };
}

/** `{ image }` for an inbound picture when the model can see it, else `{}`. */
export function viewable(
  bytes: Uint8Array,
  type: string
): { image?: PromptImage } {
  const image = promptImage(bytes, type);
  return image ? { image } : {};
}

/**
 * What the agent is given for a photo a member sent: where it is kept, and
 * the photo itself to read. A photo that could not be kept (no media server
 * here, or it did not take it: `hosted` null or failed) is still read, so a
 * bill is understood even when its picture cannot be put on a record.
 */
export function receivedPicture(
  bytes: Uint8Array,
  hosted: HostOutcome | null
): InboundPicture {
  if (hosted?.ok) return { url: hosted.url, ...viewable(bytes, hosted.type) };
  const check = checkChatImage(bytes);
  if (!check.ok) return { failed: 'it is not a supported picture' };
  return {
    failed: !hosted
      ? 'pictures cannot be stored on this bot'
      : hosted.reason === 'no-signer'
        ? 'pictures cannot be stored on this bot'
        : 'the picture server did not take it',
    ...viewable(bytes, check.type),
  };
}
