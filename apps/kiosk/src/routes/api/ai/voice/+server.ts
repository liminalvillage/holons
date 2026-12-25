// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/ai/voice — one press of the talk button, in one round trip: a
// recording (or typed text) and what the speaker can see go in, the words
// heard and the actions they ask for come out. Nothing is written here, and
// the browser only stages what comes back ($lib/voice/turn).
//
// GET reports `{ configured, speech }`: whether requests can be understood at
// all (ANTHROPIC_API_KEY), and whether they can be spoken (OPENAI_API_KEY) or
// only typed.
//
// Session-gated in production like the other /api/ai routes: without the gate
// this would be an open door to both keys.

import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import type { RequestHandler } from "./$types";
import { INTENT_LIMITS, sanitizeIntentContext } from "@holons/core/actions";
import { aiConfigured, toAIError } from "@holons/core/ai";
import { verifySession, SESSION_COOKIE } from "$lib/server/telegramAuth";
import { interpret, speechConfigured, transcribe } from "$lib/server/voice";

/** Two minutes of what the button records (16 kHz, 16-bit, mono). */
const MAX_AUDIO_BYTES = 4_000_000;

export const GET: RequestHandler = async () => {
  const configured = aiConfigured(env);
  return json({ configured, speech: configured && speechConfigured(env) });
};

export const POST: RequestHandler = async ({ request, cookies }) => {
  if (!aiConfigured(env)) {
    return json(
      { error: "Voice is not configured (set ANTHROPIC_API_KEY)." },
      { status: 503 },
    );
  }
  if (import.meta.env.PROD) {
    const profile = await verifySession(cookies.get(SESSION_COOKIE));
    if (!profile) {
      return json({ error: "Sign in to use voice." }, { status: 401 });
    }
  }

  let form: FormData;
  let context: unknown;
  try {
    form = await request.formData();
    context = JSON.parse(String(form.get("context") ?? "{}"));
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }
  const audio = form.get("audio");
  const lang = String(form.get("lang") ?? "");

  try {
    let heard = String(form.get("text") ?? "");
    if (audio instanceof Blob) {
      if (!speechConfigured(env)) {
        return json(
          { error: "Speech is not configured (set OPENAI_API_KEY)." },
          { status: 503 },
        );
      }
      if (audio.size > MAX_AUDIO_BYTES) {
        return json({ error: "The recording is too long." }, { status: 413 });
      }
      heard = await transcribe(
        audio,
        env,
        /^[a-z]{2}$/.test(lang) ? lang : undefined,
      );
    }
    heard = heard.trim().slice(0, INTENT_LIMITS.utterance);
    const calls = heard
      ? await interpret(heard, sanitizeIntentContext(context), env)
      : [];
    return json({ heard, calls });
  } catch (err) {
    const aiErr = toAIError(err);
    console.error("Voice request failed:", aiErr.kind, aiErr.message);
    return json({ error: aiErr.publicMessage }, { status: aiErr.status });
  }
};
