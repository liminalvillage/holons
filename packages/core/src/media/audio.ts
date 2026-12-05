// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Which audio a chat bot may host for a holon (voice notes): the audio
// counterpart of the chat image rules in image.ts. Bytes are sniffed, never
// trusted from the declared mime type.

/** Audio types a chat bot hosts. */
export const CHAT_AUDIO_TYPES: readonly string[] = Object.freeze(['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/webm']);

/** Largest voice note a chat bot hosts (16 MiB, WhatsApp's own media cap). */
export const MAX_CHAT_AUDIO_BYTES = 16 * 1024 * 1024;

function at(bytes: Uint8Array, offset: number, ascii: string): boolean {
  if (bytes.length < offset + ascii.length) return false;
  for (let i = 0; i < ascii.length; i++) if (bytes[offset + i] !== ascii.charCodeAt(i)) return false;
  return true;
}

/** The audio type of `bytes` from their magic number, or `fallback`. */
export function sniffAudioType(bytes: Uint8Array, fallback = ''): string {
  if (!bytes?.length) return fallback;
  if (at(bytes, 0, 'OggS')) return 'audio/ogg';
  if (at(bytes, 0, 'ID3') || (bytes[0] === 0xff && bytes.length > 1 && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (at(bytes, 4, 'ftyp')) return 'audio/mp4';
  if (at(bytes, 0, 'RIFF') && at(bytes, 8, 'WAVE')) return 'audio/wav';
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'audio/webm';
  return fallback;
}

/** Whether `bytes` are audio a chat bot may host, and its sniffed type. */
export function checkChatAudio(
  bytes: Uint8Array,
  opts: { maxBytes?: number } = {},
): { ok: true; type: string } | { ok: false; reason: 'empty' | 'too-large' | 'not-audio' } {
  if (!bytes?.length) return { ok: false, reason: 'empty' };
  if (bytes.length > (opts.maxBytes ?? MAX_CHAT_AUDIO_BYTES)) return { ok: false, reason: 'too-large' };
  const type = sniffAudioType(bytes);
  return CHAT_AUDIO_TYPES.includes(type) ? { ok: true, type } : { ok: false, reason: 'not-audio' };
}
