// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The talk button: hold, speak, let go. What was said becomes proposals in
// the panel (turn.ts, plan.ts). The kiosk never answers with sound or text.
//
// The mic is asked for on the first press and let go a minute after the last
// one, so quick follow-ups start at once and an idle screen isn't listening.

import { derived, get, writable } from "svelte/store";
import { currentUser } from "$lib/auth";
import { apiFetch } from "$lib/native/api";
import { showNotice } from "$lib/stores";
import { tr } from "$lib/i18n";
import {
  concat,
  downsample,
  encodeWav,
  judge,
  SPEECH_RATE,
} from "$lib/voice/audio";
import { addNote, beginRequest } from "$lib/voice/plan";
import { send, VOICE_ROUTE, type Spoken } from "$lib/voice/turn";

/** Requests can be understood here (typed ones at least). */
export const available = writable(false);
/** They can be spoken too. */
export const speech = writable(false);
export const recording = writable(false);
export const typeOpen = writable(false);

const inFlight = writable(0);
export const status = derived([recording, inFlight], ([$rec, $n]) =>
  $rec ? "recording" : $n ? "working" : "idle",
);

const MIC_KEEP_MS = 60_000;
/** Under the server's size limit. */
const MAX_RECORDING_MS = 110_000;
/** Fingers leave the button before the last syllable has been captured. */
const TAIL_MS = 180;
const PROBE_RETRY_MS = 30_000;

let held = false;
let stream: MediaStream | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
let limitTimer: ReturnType<typeof setTimeout> | null = null;
let probeTimer: ReturnType<typeof setTimeout> | null = null;
let take: {
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  proc: ScriptProcessorNode;
  chunks: Float32Array[];
} | null = null;

function releaseMic(): void {
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

/** A proposal is signed by whoever asks for it, so there has to be someone. */
function signedIn(): boolean {
  if (get(currentUser)) return true;
  beginRequest("");
  addNote({ kind: "login" });
  return false;
}

async function submit(said: Spoken): Promise<void> {
  inFlight.update((n) => n + 1);
  try {
    await send(said);
  } catch (err) {
    console.error("Voice request failed", err);
    addNote({ kind: "failed" });
  } finally {
    inFlight.update((n) => n - 1);
  }
}

export async function startRecording(): Promise<void> {
  if (held || take || !get(speech) || !signedIn()) return;
  held = true;
  if (releaseTimer) clearTimeout(releaseTimer);
  // Made inside the press: Safari only lets a gesture start one.
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new Ctx();
  void ctx.resume();
  try {
    if (!stream?.active)
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
  } catch {
    held = false;
    void ctx.close();
    showNotice(tr("voice.micUnavailable"));
    return;
  }
  if (!held) {
    // Let go while the browser was still asking for the mic.
    void ctx.close();
    releaseMic();
    return;
  }
  const source = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  proc.onaudioprocess = (e) => {
    chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  };
  source.connect(proc);
  proc.connect(ctx.destination);
  take = { ctx, source, proc, chunks };
  recording.set(true);
  limitTimer = setTimeout(() => stopRecording(), MAX_RECORDING_MS);
}

/** The button was let go; `discard` drops what was said (page going away). */
export function stopRecording(discard = false): void {
  held = false;
  if (limitTimer) clearTimeout(limitTimer);
  limitTimer = null;
  if (!get(recording)) return;
  recording.set(false);
  if (discard) finish(true);
  else setTimeout(() => finish(false), TAIL_MS);
}

function finish(discard: boolean): void {
  if (!take) return;
  const { ctx, source, proc, chunks } = take;
  take = null;
  source.disconnect();
  proc.disconnect();
  const rate = ctx.sampleRate;
  void ctx.close();
  releaseTimer = setTimeout(releaseMic, MIC_KEEP_MS);
  if (discard) return;

  const samples = concat(chunks);
  const verdict = judge(samples, rate);
  if (verdict !== "ok") {
    showNotice(
      tr(verdict === "short" ? "voice.holdToTalk" : "voice.nothingHeard"),
    );
    return;
  }
  const wav = encodeWav(downsample(samples, rate), Math.min(rate, SPEECH_RATE));
  void submit({ audio: wav });
}

/** A typed or pasted request takes the same path, minus the recording. */
export function sendTyped(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || !get(available)) return false;
  typeOpen.set(false);
  if (signedIn()) void submit({ text: trimmed });
  return true;
}

async function probe(): Promise<void> {
  try {
    const res = await apiFetch(VOICE_ROUTE);
    const body = (await res.json()) as {
      configured?: boolean;
      speech?: boolean;
    };
    available.set(!!body.configured);
    speech.set(!!body.speech && !!navigator.mediaDevices?.getUserMedia);
  } catch {
    // A wall screen can boot before its network does.
    probeTimer = setTimeout(() => void probe(), PROBE_RETRY_MS);
  }
}

/** Ask the server what it offers; returns a teardown for the layout. */
export function initVoice(): () => void {
  void probe();
  return () => {
    if (probeTimer) clearTimeout(probeTimer);
    stopRecording(true);
    releaseMic();
    available.set(false);
    speech.set(false);
  };
}
