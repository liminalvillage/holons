// SPDX-License-Identifier: AGPL-3.0-or-later
// The promo's song, synthesized from nothing: ONE warm, unhurried track at a
// constant 96 bpm (beat 0.625 s, bar 2.5 s) over one major-seventh loop
// (Dmaj9 Bm9 Gmaj9 A6sus, one bar each). Mallet melody, electric-piano chords,
// round sub bass, brushed shuffle hats, finger snaps — teamwork, not a rave.
// The video is cut to this bar grid, so scenes change with the song.
//
//   node music.mjs <out.wav> promo     the whole song, 35 s (14 bars)
//   node music.mjs <out.wav> preview   the App Store / iPad preview: the same
//                                      song from the drop (5 s) to the outro (30 s)
//
// Song map (promo seconds; comp.html follows it):
//    0–  5  intro: e-piano chords, mallet motif, no drums     (logo)
//    5– 15  groove: kick, bass, snaps on 2 and 4              (tasks, expenses)
//   15– 20  + shaker 16ths, mallet answers an octave up       (value flows)
//   20– 25  breath: kick drops out, pad opens, riser          (status)
//   25– 30  full + a mallet chime on every half-bar cut       (montage)
//   30– 35  outro: a last Dmaj9 rings out                     (logo)
// Writes a 16-bit 48 kHz stereo WAV. Deterministic (seeded noise).
import fs from "fs";

const [out, which = "promo"] = process.argv.slice(2);
const SR = 48000,
  BEAT = 60 / 96,
  BAR = 4 * BEAT,
  TOTAL = 14 * BAR;
const DROP = 2 * BAR,
  SHAKER = 6 * BAR,
  BREATH = [8 * BAR, 10 * BAR],
  CHIMES = [10 * BAR, 12 * BAR],
  OUTRO = 12 * BAR;

const N = Math.round(TOTAL * SR);
const L = new Float32Array(N),
  R = new Float32Array(N);
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
// Dmaj9, Bm9, Gmaj9, A6sus — voiced close, around middle C.
const CHORDS = [
  [50, 54, 57, 61, 64],
  [47, 50, 54, 57, 61],
  [43, 47, 50, 54, 57],
  [45, 50, 52, 54, 57],
];
const chordIdx = (t) => (t >= OUTRO ? 0 : Math.floor(t / BAR) % 4);
let seed = 23;
const rnd = () =>
  ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const mod = (x, n) => ((x % n) + n) % n;
// Noise is never used raw: a one-pole high-pass for the percussion (air, not
// hiss) and a sweeping one-pole low-pass for the risers (a soft whoosh).
let hpPrev = 0,
  hpOut = 0,
  lp = 0;
const airy = () => {
  const x = rnd();
  hpOut = 0.6 * (hpOut + x - hpPrev);
  hpPrev = x;
  return hpOut;
};
// Mallet motif in 8ths (scale degrees of D major pentatonic, -1 = rest), two bars long.
const PENT = [62, 64, 66, 69, 71, 74, 76, 78];
const MOTIF = [0, -1, 2, 3, -1, 4, 3, 2, 1, -1, 2, -1, 0, 1, -1, -1];
const ANSWER = [5, 4, -1, 3, 4, -1, 2, 3, 5, -1, 6, 5, 4, -1, 3, -1];

// Shuffle: the off-8th sits late (swung 8ths).
const SWING = 0.58;
function swung(t) {
  const beat = Math.floor(t / BEAT),
    within = t - beat * BEAT,
    off = SWING * BEAT;
  return within < off
    ? { k: beat * 2, since: within }
    : { k: beat * 2 + 1, since: within - off };
}

for (let i = 0; i < N; i++) {
  const t = i / SR;
  const ci = chordIdx(t),
    ch = CHORDS[ci];
  const kb = Math.floor(t / BEAT),
    sinceBeat = t - kb * BEAT;
  const sinceBar = t >= OUTRO ? t - OUTRO : mod(t, BAR);
  const breath = t >= BREATH[0] && t < BREATH[1];
  const groove = t >= DROP && t < OUTRO;

  // E-piano: sine + a bell tine at 14x, struck on 1 and the "and" of 2.
  let ep = 0;
  const hits = [0, 1.5 * BEAT];
  for (const h of hits) {
    const a = sinceBar - h;
    if (a < 0 || (t >= OUTRO && h > 0)) continue;
    const env = Math.exp(-a * (t >= OUTRO ? 0.7 : 2.2));
    for (const m of ch) {
      const f = hz(m);
      ep +=
        env *
        (Math.sin(
          2 * Math.PI * f * t +
            0.6 * Math.sin(2 * Math.PI * f * t) * Math.exp(-a * 6),
        ) +
          0.12 * Math.exp(-a * 12) * Math.sin(2 * Math.PI * f * 14 * t));
    }
  }
  ep *= 0.032 * (breath ? 0.8 : 1);

  // Pad under the breath and the outro: slow, airy, detuned.
  let pad = 0;
  if (breath || t >= OUTRO - BAR) {
    const sw = breath
      ? Math.min(1, (t - BREATH[0]) / BAR)
      : Math.min(1, (t - OUTRO + BAR) / BAR);
    for (const m of ch)
      for (const d of [-0.5, 0.5])
        pad += Math.sin(2 * Math.PI * hz(m + 12) * (1 + d / 100) * t);
    pad *= 0.012 * sw;
  }

  // Mallet (marimba-ish): fundamental + 4x partial, fast decay, swung 8ths.
  const { k: k8, since: since8 } = swung(t);
  let mal = 0;
  const phrase = t >= SHAKER && t < BREATH[0] ? ANSWER : MOTIF;
  const deg = phrase[mod(k8, 16)];
  if (deg >= 0 && !(t >= OUTRO && t > OUTRO + BEAT)) {
    const f = hz(PENT[deg] + (t >= SHAKER && t < BREATH[0] ? 0 : 0));
    const a = since8;
    mal =
      (Math.sin(2 * Math.PI * f * a) +
        0.35 * Math.exp(-a * 30) * Math.sin(2 * Math.PI * f * 4 * a)) *
      Math.exp(-a * 9);
    mal *= 0.11 * (t < DROP ? 0.85 : breath ? 0.6 : 1);
  }

  let kick = 0,
    bass = 0,
    hat = 0,
    snap = 0,
    shk = 0,
    fx = 0;
  if (groove) {
    // Kick on 1 and 3 (and a ghost before 3), soft and round.
    const kpos = mod(kb, 4);
    if (!breath && (kpos === 0 || kpos === 2)) {
      const f = 48 + 70 * Math.exp(-sinceBeat * 28);
      kick =
        0.5 * Math.exp(-sinceBeat * 7) * Math.sin(2 * Math.PI * f * sinceBeat);
    }
    // Sub bass: root on the beat, fifth on the swung off-8th of beat 4.
    const root = ch[0] - 12 - (ch[0] > 48 ? 12 : 0);
    const bm =
      mod(kb, 4) === 3 && since8 < BEAT && mod(k8, 2) === 1 ? root + 7 : root;
    const pump = breath ? 0.75 : 1 - 0.5 * Math.exp(-sinceBeat * 8);
    bass =
      0.16 *
      pump *
      (Math.sin(2 * Math.PI * hz(bm) * t) +
        0.18 * Math.sin(4 * Math.PI * hz(bm) * t));
    // Brushed hats on every swung 8th, accent on the off-beat.
    hat = (mod(k8, 2) ? 0.03 : 0.014) * Math.exp(-since8 * 60) * airy();
    // Finger snaps on 2 and 4.
    if (kpos === 1 || kpos === 3)
      snap =
        Math.exp(-sinceBeat * 38) *
        (0.08 * airy() + 0.03 * Math.sin(2 * Math.PI * 1700 * sinceBeat));
    // Shaker 16ths from the flows scene on.
    if (t >= SHAKER) {
      const s16 = mod(t, BEAT / 4);
      shk = 0.012 * Math.exp(-s16 * 90) * airy() * (breath ? 0.6 : 1);
    }
  }
  // A gentle riser into the bar after the breath, a soft swell into the drop.
  const riser = (a, b, g) => {
    if (t < a || t >= b) return 0;
    const x = (t - a) / (b - a),
      k = 0.002 + 0.06 * x * x; // cutoff opens as it rises
    lp += k * (rnd() - lp);
    return g * x * x * lp * 6;
  };
  fx +=
    riser(DROP - BAR, DROP, 0.03) + riser(BREATH[1] - BAR, BREATH[1], 0.035);
  for (const at of [DROP, BREATH[1], OUTRO]) {
    const dt = t - at;
    if (dt < 0 || dt > 2) continue;
    fx +=
      0.28 *
      Math.exp(-dt * 4) *
      Math.sin(2 * Math.PI * (46 + 20 * Math.exp(-dt * 10)) * dt);
  }
  // A two-note chime on every half-bar cut of the montage.
  if (t >= CHIMES[0] && t < CHIMES[1]) {
    const dt = mod(t - CHIMES[0], BAR / 2),
      n = Math.floor((t - CHIMES[0]) / (BAR / 2));
    const f = hz([74, 78, 76, 81][n % 4]);
    fx +=
      0.06 *
      Math.exp(-dt * 6) *
      (Math.sin(2 * Math.PI * f * dt) +
        0.5 * Math.sin(2 * Math.PI * f * 2.01 * dt));
  }

  const pan = 0.35 * Math.sin((2 * Math.PI * t) / (2 * BAR));
  const fade = Math.min(1, (TOTAL - t) / 3),
    fin = Math.min(1, t / 0.2);
  // Intro and outro carry the chords alone: lift them to sit near the groove.
  const lift = t < DROP || t >= OUTRO ? 2.2 : 1;
  const c = ((ep + pad) * lift + bass + kick + snap + fx) * fade * fin;
  L[i] = c + mal * lift * (1 - pan) * fade + hat * 0.9 + shk * 1.2;
  R[i] = c + mal * lift * (1 + pan) * fade + hat * 0.6 + shk * 0.8;
}

// A small room: two short cross-fed delays.
for (const [ms, g] of [
  [0.0371, 0.18],
  [0.0533, 0.14],
]) {
  const D = Math.round(SR * ms);
  for (let i = D; i < N; i++) {
    L[i] += g * R[i - D];
    R[i] += g * L[i - D];
  }
}
// And a dotted-8th echo on the mallets' bus, already mixed: light.
{
  const D = Math.round(SR * 0.75 * BEAT);
  for (let i = D; i < N; i++) {
    L[i] += 0.12 * L[i - D];
    R[i] += 0.12 * R[i - D];
  }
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
    Math.round(Math.tanh(L[i] * g * 1.05 * e) * 32767),
    44 + j * 4,
  );
  buf.writeInt16LE(
    Math.round(Math.tanh(R[i] * g * 1.05 * e) * 32767),
    46 + j * 4,
  );
}
fs.writeFileSync(out, buf);
console.log(`${which}: ${(M / SR).toFixed(2)} s at 96 bpm`);
