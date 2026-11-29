// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Voice notes. Transcription reuses `@holons/voice-ui`'s OpenAI Whisper STT
 * provider (<SURFACE>_STT=openai + OPENAI_API_KEY); with it off, the bots ask
 * for text instead.
 *
 * TODO: offer the local whisper.cpp leg too (voice-ui's WhisperCppSTTProvider)
 * once it can take ogg/opus and AAC without an ffmpeg step.
 */
export interface Transcriber {
  transcribe(audio: Buffer, mime?: string): Promise<string>;
}

export async function createTranscriber(
  mode: 'openai' | 'off',
  apiKey: string | undefined
): Promise<Transcriber | null> {
  if (mode !== 'openai' || !apiKey) return null;
  const { OpenAISTTProvider } =
    await import('@holons/voice-ui/src/providers/stt/openai.js');
  const stt = new OpenAISTTProvider({ apiKey });
  return {
    transcribe: (audio, mime) => stt.transcribe(audio, whisperMime(mime)),
  };
}

/**
 * The type to label audio with for Whisper. Signal voice notes are AAC,
 * which Whisper does not list; it probes the content but checks the file
 * extension, so AAC goes up labelled as m4a. (Needs a live check — see the
 * Signal PR.)
 */
export function whisperMime(mime: string | undefined): string {
  const m = (mime ?? '').toLowerCase();
  if (m.includes('aac')) return 'audio/mp4';
  return m || 'audio/ogg';
}
