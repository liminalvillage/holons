// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { concat, downsample, encodeWav, judge } from "./audio";

const tone = (seconds: number, rate: number, level: number) =>
  Float32Array.from(
    { length: Math.round(seconds * rate) },
    (_, i) => level * Math.sin((2 * Math.PI * 220 * i) / rate),
  );

describe("a recording, before it is sent", () => {
  it("is brought to 16 kHz with its length and loudness kept", () => {
    const out = downsample(tone(1, 48_000, 0.5), 48_000);
    expect(out.length).toBe(16_000);
    expect(Math.max(...out)).toBeCloseTo(0.5, 1);
    const slow = tone(1, 8_000, 0.5);
    expect(downsample(slow, 8_000)).toBe(slow);
  });

  it("is dropped when it is a tap or a silence", () => {
    expect(judge(tone(0.2, 48_000, 0.5), 48_000)).toBe("short");
    expect(judge(tone(2, 48_000, 0.001), 48_000)).toBe("silent");
    // One word in a long quiet stretch still counts.
    const word = concat([
      tone(3, 48_000, 0.0005),
      tone(0.3, 48_000, 0.05),
      tone(3, 48_000, 0.0005),
    ]);
    expect(judge(word, 48_000)).toBe("ok");
  });

  it("travels as a 16-bit mono WAV", async () => {
    const wav = new DataView(
      await encodeWav(tone(1, 16_000, 1), 16_000).arrayBuffer(),
    );
    expect(wav.byteLength).toBe(44 + 32_000);
    expect(wav.getUint32(24, true)).toBe(16_000);
    expect(wav.getUint16(34, true)).toBe(16);
  });
});
