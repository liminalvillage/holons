// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Voice notes. Transcription reuses `@holons/voice-ui`'s OpenAI Whisper STT
 * provider (WHATSAPP_STT=openai + OPENAI_API_KEY); with it off, the bot asks
 * for text instead.
 *
 * TODO: offer the local whisper.cpp leg too (voice-ui's WhisperCppSTTProvider)
 * once it can take WhatsApp's ogg/opus without an ffmpeg step.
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
  return new OpenAISTTProvider({ apiKey });
}
