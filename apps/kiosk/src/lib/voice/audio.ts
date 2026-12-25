// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the talk button does to a recording before it is sent: 16 kHz mono,
// which is all speech recognition uses and a third of the upload, as a WAV.

/** The rate recordings are sent at. */
export const SPEECH_RATE = 16_000;
/** Shorter than this is a tap, not a message. */
const MIN_SECONDS = 0.35;
/** Below this loudness nobody spoke (full scale is 1). */
const SILENCE_RMS = 0.004;

export function concat(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** Averaged down to `to`; a slower recording is left as it is. */
export function downsample(
  samples: Float32Array,
  from: number,
  to = SPEECH_RATE,
): Float32Array {
  if (from <= to) return samples;
  const step = from / to;
  const out = new Float32Array(Math.floor(samples.length / step));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * step);
    const b = Math.min(samples.length, Math.floor((i + 1) * step));
    let sum = 0;
    for (let k = a; k < b; k++) sum += samples[k];
    out[i] = sum / Math.max(1, b - a);
  }
  return out;
}

/**
 * Whether a recording is worth sending. A recogniser given silence makes
 * words up, and those would come back as proposals nobody asked for.
 */
export function judge(
  samples: Float32Array,
  rate: number,
): "ok" | "short" | "silent" {
  if (samples.length < rate * MIN_SECONDS) return "short";
  const win = Math.floor(rate / 10);
  for (let at = 0; at + win <= samples.length; at += win) {
    let sum = 0;
    for (let i = at; i < at + win; i++) sum += samples[i] * samples[i];
    if (Math.sqrt(sum / win) >= SILENCE_RMS) return "ok";
  }
  return "silent";
}

/** Encode mono Float32 samples as a 16-bit PCM WAV. */
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits/sample
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++, off += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([bytes], { type: "audio/wav" });
}
