// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "Commons", the Hubs Network promo song: ONE track at a constant 96 bpm
// (beat 0.625 s, bar 2.5 s) in D major, one warm loop D – Bm – G – A (a bar
// each) from start to end. Mallets, a kalimba-like tune, a felt pad, a
// round bass, kick, shaker and claps — a neighbourhood, not a nightclub.
// The video is cut on its bar grid (comp.html follows this map).
//
//   node music.mjs <out.wav> promo      the whole song, 35 s
//   node music.mjs <out.wav> preview    the App Store preview: the same song
//                                       from the drop (5 s) to the outro (30 s)
//
// Song map (promo seconds):
//    0– 5  intro: pad, mallet arpeggio, a soft riser         (logo)
//    5–10  drop: kick, bass, shaker                          (tasks wall)
//   10–15  + claps on 2 and 4                                (calendar)
//   15–20  + the tune                                        (the deck)
//   20–30  full, a bell on every bar's cut                   (offers, library,
//                                                             stock, balances)
//   30–35  outro: D major rings out                          (logo)
// Writes a 16-bit 48 kHz stereo WAV. Deterministic (seeded noise).
import fs from "fs";

const [out, which = "promo"] = process.argv.slice(2);
const SR = 48000,
  BPM = 96,
  BEAT = 60 / BPM,
  BAR = 4 * BEAT,
  TOTAL = 14 * BAR;
const DROP = 2 * BAR,
  CLAPS = 4 * BAR,
  TUNE = 6 * BAR,
  BELLS = [8 * BAR, 12 * BAR],
  OUTRO = 12 * BAR;

const N = Math.round(TOTAL * SR);
const L = new Float32Array(N),
  R = new Float32Array(N);
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
// D, Bm, G, A — root position triads around middle C.
const CHORDS = [
  [62, 66, 69],
  [59, 62, 66],
  [55, 59, 62],
  [57, 61, 64],
];
const chordAt = (t) =>
  t >= OUTRO ? [50, 62, 66, 69, 74] : CHORDS[Math.floor(t / BAR) % 4];
// The tune: D-major pentatonic, two bars long, in eighths (null = rest).
const TUNE_NOTES = [
  78,
  null,
  76,
  74,
  76,
  null,
  81,
  null,
  78,
  76,
  74,
  null,
  71,
  74,
  null,
  null,
];
let seed = 11;
const rnd = () =>
  ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const mod = (x, n) => ((x % n) + n) % n;
// A mallet: a sine with a bright, fast-decaying 4th partial.
const mallet = (f, dt, decay = 7) =>
  Math.exp(-dt * decay) *
  (Math.sin(2 * Math.PI * f * dt) +
    0.35 * Math.exp(-dt * 30) * Math.sin(2 * Math.PI * f * 4 * dt));

let lp = 0; // one-pole state for the shaker
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const ch = chordAt(t);
  const kb = Math.floor(t / BEAT),
    sinceBeat = t - kb * BEAT;
  const E = BEAT / 2,
    k8 = Math.floor(t / E),
    since8 = t - k8 * E;
  const S16 = BEAT / 4,
    k16 = Math.floor(t / S16),
    since16 = t - k16 * S16;
  const groove = t >= DROP && t < OUTRO;

  // Felt pad: soft detuned sines, swelling at each bar.
  const age = t >= OUTRO ? t - OUTRO : mod(t, BAR);
  let pad = 0;
  for (const m of ch)
    for (const d of [-0.4, 0.4]) {
      const f = hz(m - 12) * (1 + d / 100);
      pad +=
        Math.sin(2 * Math.PI * f * t) +
        0.25 * Math.sin(4 * Math.PI * f * t + d);
    }
  pad *=
    0.028 *
    Math.min(1, 0.3 + age / 0.8) *
    (t >= OUTRO ? Math.exp(-age * 0.35) * 1.4 : 1);

  // Mallet arpeggio: eighths, up and down the chord with an octave on top.
  const seq = [0, 1, 2, 3, 2, 1, 2, 3];
  const notes = [...ch.slice(0, 3), ch[0] + 12];
  const am =
    notes[seq[mod(k8, 8)]] + (t < DROP ? 0 : 12 * (mod(k8, 16) > 13 ? 1 : 0));
  const arpGain = t < DROP ? 0.75 : t >= OUTRO ? 0 : 1;
  const arp = 0.09 * arpGain * mallet(hz(am), since8, 6);

  // The tune, from bar 6 to the outro.
  let tune = 0;
  if (t >= TUNE && t < OUTRO) {
    const n = TUNE_NOTES[mod(k8, 16)];
    if (n)
      tune =
        0.085 * mallet(hz(n - 12), since8, 4.5) +
        0.03 * Math.exp(-since8 * 3) * Math.sin(2 * Math.PI * hz(n) * since8);
  }

  let kick = 0,
    bass = 0,
    shaker = 0,
    clap = 0,
    fx = 0;
  if (groove) {
    // Four on the floor, round and low.
    const f = 48 + 80 * Math.exp(-sinceBeat * 28);
    kick =
      0.5 * Math.exp(-sinceBeat * 8) * Math.sin(2 * Math.PI * f * sinceBeat);
    // Bass: root on the beat, fifth on the "and" of 4.
    const offBeat = mod(kb, 4) === 3 && since8 < sinceBeat;
    const root = hz(ch[0] - 24 + (mod(k8, 8) === 7 ? 7 : 0));
    const pump = 1 - 0.6 * Math.exp(-sinceBeat * 6);
    bass =
      0.16 *
      pump *
      (Math.sin(2 * Math.PI * root * t) +
        0.2 * Math.sin(4 * Math.PI * root * t)) *
      (offBeat ? 1 : 1);
    // Shaker: filtered noise on the sixteenths, accent on the off-beats.
    const acc = mod(k16, 2) === 1 ? 1 : 0.45;
    lp += 0.5 * (rnd() - lp);
    shaker = 0.026 * acc * Math.exp(-since16 * 55) * (rnd() - lp);
    // Claps on 2 and 4 from bar 4.
    if (t >= CLAPS && (mod(kb, 4) === 1 || mod(kb, 4) === 3)) {
      const c = sinceBeat;
      clap =
        0.06 *
        rnd() *
        (Math.exp(-c * 30) +
          0.6 * Math.exp(-Math.max(0, c - 0.012) * 30) * (c > 0.012 ? 1 : 0));
    }
  }

  // Riser into the drop; a soft swell into the tune.
  if (t < DROP) {
    const x = t / DROP;
    fx +=
      0.03 * x * x * x * rnd() * Math.sin(2 * Math.PI * (300 + 2400 * x) * t);
  }
  // A low thump on the drop and the outro.
  for (const at of [DROP, OUTRO]) {
    const dt = t - at;
    if (dt >= 0 && dt < 2)
      fx +=
        0.35 *
        Math.exp(-dt * 3) *
        Math.sin(2 * Math.PI * (42 + 25 * Math.exp(-dt * 9)) * dt);
  }
  // A bell on every bar line through the montage (each scene is one bar).
  if (t >= BELLS[0] && t < BELLS[1]) {
    const dt = mod(t - BELLS[0], BAR);
    fx +=
      0.06 * mallet(hz(ch[0] + 24), dt, 3) +
      0.03 * mallet(hz(ch[2] + 24), dt, 3);
  }
  // The outro chord, struck once.
  if (t >= OUTRO) {
    const dt = t - OUTRO;
    for (const m of ch) fx += 0.05 * mallet(hz(m + 12), dt, 1.2);
  }

  const fade = Math.min(1, (TOTAL - t) / 2.5),
    fin = Math.min(1, t / 0.3);
  const pan = Math.sin(k8 * 1.3) * 0.35;
  const c = (pad + bass + kick + clap + fx) * fade * fin;
  L[i] = c + (arp * (1 - pan) + tune * 0.9) * fade * fin + shaker * 0.9;
  R[i] = c + (arp * (1 + pan) + tune * 1.1) * fade * fin - shaker * 0.9;
}

// A small room: two short feedback delays, crossed.
for (const [d, g] of [
  [Math.round(SR * 0.0371), 0.22],
  [Math.round(SR * 0.0513), 0.18],
])
  for (let i = d; i < N; i++) {
    L[i] += g * R[i - d];
    R[i] += g * L[i - d];
  }
// And a dotted-eighth echo on the whole mix, quietly.
const D = Math.round(SR * 0.75 * BEAT);
for (let i = D; i < N; i++) {
  L[i] += 0.14 * R[i - D];
  R[i] += 0.14 * L[i - D];
}

const [a, z] = which === "preview" ? [DROP, OUTRO] : [0, TOTAL];
const s0 = Math.round(a * SR),
  s1 = Math.round(z * SR),
  M = s1 - s0;
let peak = 0;
for (let i = s0; i < s1; i++)
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const g = 0.9 / peak,
  buf = Buffer.alloc(44 + M * 4);
buf.write("RIFF", 0);
buf.writeUInt32LE(36 + M * 4, 4);
buf.write("WAVEfmt ", 8);
buf.writeUInt32LE(16, 16);
buf.writeUInt16LE(1, 20);
buf.writeUInt16LE(2, 22);
buf.writeUInt32LE(SR, 24);
buf.writeUInt32LE(SR * 4, 28);
buf.writeUInt16LE(4, 32);
buf.writeUInt16LE(16, 34);
buf.write("data", 36);
buf.writeUInt32LE(M * 4, 40);
for (let j = 0; j < M; j++) {
  const i = s0 + j,
    tt = j / SR;
  const e =
    which === "preview" ? Math.min(1, tt / 0.05, (M / SR - tt) / 1.5) : 1;
  buf.writeInt16LE(
    Math.round(Math.tanh(L[i] * g * 1.1 * e) * 32767),
    44 + j * 4,
  );
  buf.writeInt16LE(
    Math.round(Math.tanh(R[i] * g * 1.1 * e) * 32767),
    46 + j * 4,
  );
}
fs.writeFileSync(out, buf);
console.log(`${which}: ${(M / SR).toFixed(2)} s at ${BPM} bpm`);
