// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { writeFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import {
  convertToOgg,
  needsConversion,
  transcriberFor,
  whisperMime,
  type FfmpegRunner,
} from './voice.js';

/** A fake ffmpeg that writes "OGG" to the output path (the last argument). */
const fakeFfmpeg: FfmpegRunner = async (_bin, args) => {
  await writeFile(args[args.length - 1], 'OGG');
};

describe('voice notes', () => {
  it('knows which audio needs converting', () => {
    expect(needsConversion('audio/aac')).toBe(true);
    expect(needsConversion('audio/mp4')).toBe(true);
    expect(needsConversion('audio/ogg; codecs=opus')).toBe(false);
    expect(whisperMime('audio/aac')).toBe('audio/mp4');
    expect(whisperMime(undefined)).toBe('audio/ogg');
  });

  it('converts AAC to Ogg/Opus before transcribing', async () => {
    const stt = vi.fn(async () => 'buy bread');
    const run = vi.fn(fakeFfmpeg);
    const t = transcriberFor(stt, { run });
    expect(await t.transcribe(Buffer.from('aac'), 'audio/aac')).toBe(
      'buy bread'
    );
    expect(stt).toHaveBeenCalledWith(Buffer.from('OGG'), 'audio/ogg');
    const args = run.mock.calls[0][1];
    expect(args).toContain('libopus');
    expect(args.find(a => a.endsWith('.aac'))).toBeTruthy();
  });

  it('passes WhatsApp Opus notes straight through', async () => {
    const stt = vi.fn(async () => 'hi');
    const run = vi.fn(fakeFfmpeg);
    await transcriberFor(stt, { run }).transcribe(
      Buffer.from('x'),
      'audio/ogg; codecs=opus'
    );
    expect(run).not.toHaveBeenCalled();
    expect(stt).toHaveBeenCalledWith(
      Buffer.from('x'),
      'audio/ogg; codecs=opus'
    );
  });

  it('falls back to the original when ffmpeg fails or is off', async () => {
    const stt = vi.fn(async () => 'ok');
    const warn = vi.fn();
    const failing: FfmpegRunner = async () => {
      throw new Error('ENOENT');
    };
    await transcriberFor(stt, { run: failing, onWarning: warn }).transcribe(
      Buffer.from('a'),
      'audio/aac'
    );
    expect(stt).toHaveBeenLastCalledWith(Buffer.from('a'), 'audio/mp4');
    expect(warn).toHaveBeenCalled();
    const run = vi.fn(fakeFfmpeg);
    await transcriberFor(stt, { ffmpeg: 'off', run }).transcribe(
      Buffer.from('a'),
      'audio/aac'
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses an empty conversion', async () => {
    const empty: FfmpegRunner = async (_b, args) => {
      await writeFile(args[args.length - 1], '');
    };
    await expect(
      convertToOgg(Buffer.from('a'), 'audio/aac', 'ffmpeg', empty)
    ).rejects.toThrow(/no audio/);
  });
});
