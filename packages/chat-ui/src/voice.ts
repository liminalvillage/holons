// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Voice notes. Transcription reuses `@holons/voice-ui`'s OpenAI Whisper STT
 * provider (<SURFACE>_STT=openai + OPENAI_API_KEY); with it off, the bots ask
 * for text instead.
 *
 * Signal voice notes are AAC (often in an MP4/M4A box), which Whisper does
 * not list. When ffmpeg is available (CHAT_FFMPEG, default `ffmpeg`; it is
 * in the Signal image) such audio is converted to Ogg/Opus, 16 kHz mono,
 * first. If ffmpeg is missing or fails, the original goes up labelled as
 * m4a (Whisper probes the content); if that fails too, the member is asked
 * to write it as text.
 *
 * TODO: offer the local whisper.cpp leg too (voice-ui's WhisperCppSTTProvider)
 * on top of the same conversion.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Transcriber {
  transcribe(audio: Buffer, mime?: string): Promise<string>;
}

/** Runs ffmpeg with arguments (tests inject a fake). */
export type FfmpegRunner = (bin: string, args: string[]) => Promise<void>;

export interface TranscriberOptions {
  /** ffmpeg binary, or null/'off' to never convert. Default 'ffmpeg'. */
  ffmpeg?: string | null;
  run?: FfmpegRunner;
  onWarning?: (message: string, meta?: Record<string, unknown>) => void;
}

/** The speech-to-text call (the OpenAI provider in production). */
export type SttCall = (audio: Buffer, mime: string) => Promise<string>;

export async function createTranscriber(
  mode: 'openai' | 'off',
  apiKey: string | undefined,
  options: TranscriberOptions = {}
): Promise<Transcriber | null> {
  if (mode !== 'openai' || !apiKey) return null;
  const { OpenAISTTProvider } =
    await import('@holons/voice-ui/src/providers/stt/openai.js');
  const stt = new OpenAISTTProvider({ apiKey });
  return transcriberFor((audio, mime) => stt.transcribe(audio, mime), options);
}

/** A transcriber over any STT call, converting audio Whisper cannot take. */
export function transcriberFor(
  stt: SttCall,
  options: TranscriberOptions = {}
): Transcriber {
  const bin = ffmpegBinary(options.ffmpeg);
  const run = options.run ?? execFfmpeg;
  return {
    async transcribe(audio, mime) {
      if (bin && needsConversion(mime)) {
        try {
          const ogg = await convertToOgg(audio, mime, bin, run);
          return await stt(ogg, 'audio/ogg');
        } catch (err) {
          options.onWarning?.('Audio conversion failed; sending the original', {
            error: String(err),
          });
        }
      }
      return stt(audio, whisperMime(mime));
    },
  };
}

function ffmpegBinary(raw: string | null | undefined): string | null {
  if (raw === null) return null;
  const v = (raw ?? 'ffmpeg').trim();
  if (!v || /^(off|false|no|0|none)$/i.test(v)) return null;
  return v;
}

/** Audio types Whisper does not take as-is and ffmpeg should convert. */
export function needsConversion(mime: string | undefined): boolean {
  return /(aac|mp4|m4a|3gpp|amr|x-caf)/i.test(mime ?? '');
}

function extensionFor(mime: string | undefined): string {
  const m = (mime ?? '').toLowerCase();
  if (m.includes('aac')) return 'aac';
  if (m.includes('3gpp')) return '3gp';
  if (m.includes('amr')) return 'amr';
  if (m.includes('caf')) return 'caf';
  return 'm4a';
}

/** Convert audio to Ogg/Opus, 16 kHz mono, through temp files. */
export async function convertToOgg(
  audio: Buffer,
  mime: string | undefined,
  bin = 'ffmpeg',
  run: FfmpegRunner = execFfmpeg
): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'holons-voice-'));
  try {
    const input = join(dir, `in.${extensionFor(mime)}`);
    const output = join(dir, 'out.ogg');
    await writeFile(input, audio);
    await run(bin, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      input,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'libopus',
      '-b:a',
      '24k',
      output,
    ]);
    const out = await readFile(output);
    if (!out.length) throw new Error('ffmpeg produced no audio');
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const execFfmpeg: FfmpegRunner = (bin, args) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 30_000 }, err =>
      err ? reject(err) : resolve()
    );
  });

/**
 * The type to label unconverted audio with for Whisper: AAC goes up as m4a
 * (Whisper probes the content but checks the file extension).
 */
export function whisperMime(mime: string | undefined): string {
  const m = (mime ?? '').toLowerCase();
  if (m.includes('aac')) return 'audio/mp4';
  return m || 'audio/ogg';
}
