// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { checkChatAudio, MAX_CHAT_AUDIO_BYTES, sniffAudioType } from './index.js';

const ascii = (s: string, pad = 16) => {
  const b = new Uint8Array(Math.max(pad, s.length));
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
};

describe('chat audio', () => {
  it('sniffs voice-note formats by magic number', () => {
    expect(sniffAudioType(ascii('OggS'))).toBe('audio/ogg');
    expect(sniffAudioType(ascii('ID3'))).toBe('audio/mpeg');
    expect(sniffAudioType(ascii('\0\0\0\x20ftypM4A '))).toBe('audio/mp4');
    expect(sniffAudioType(ascii('RIFF\0\0\0\0WAVE'))).toBe('audio/wav');
    expect(sniffAudioType(ascii('hello'))).toBe('');
  });

  it('accepts audio, refuses empty, oversized and non-audio bytes', () => {
    expect(checkChatAudio(ascii('OggS'))).toEqual({ ok: true, type: 'audio/ogg' });
    expect(checkChatAudio(new Uint8Array())).toEqual({ ok: false, reason: 'empty' });
    expect(checkChatAudio(ascii('OggS'), { maxBytes: 2 })).toEqual({ ok: false, reason: 'too-large' });
    expect(checkChatAudio(ascii('\x89PNG'))).toEqual({ ok: false, reason: 'not-audio' });
    expect(MAX_CHAT_AUDIO_BYTES).toBe(16 * 1024 * 1024);
  });
});
