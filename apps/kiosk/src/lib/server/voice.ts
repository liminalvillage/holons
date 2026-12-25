// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the push-to-talk button needs from a server, both keys staying there:
// speech to text (OpenAI, or anything that speaks its transcription endpoint)
// and one Claude call that turns the words into proposed actions. The prompt,
// the tools and the reading of the answer are core's (`@holons/core/actions`).
// Nothing is written here: the calls go back to the browser, which stages
// them for the person to accept.

import {
  INTENT_TOOLS,
  buildIntentPrompt,
  readIntentCalls,
  type IntentCall,
  type IntentContext,
} from "@holons/core/actions";
import {
  AIError,
  aiModel,
  complete,
  createClaude,
  type AIEnv,
  type CompleteOptions,
} from "@holons/core/ai";

/** Whether this server can turn speech into text. */
export function speechConfigured(env: AIEnv): boolean {
  return (env.OPENAI_API_KEY ?? "").trim() !== "";
}

/** The words in a recording; empty when nobody spoke. */
export async function transcribe(
  audio: Blob,
  env: AIEnv,
  language?: string,
): Promise<string> {
  const base = (env.OPENAI_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const form = new FormData();
  form.append("file", audio, "utterance.wav");
  form.append("model", (env.VOICE_STT_MODEL ?? "").trim() || "whisper-1");
  if (language) form.append("language", language);
  let res: Response;
  try {
    res = await fetch(
      `${base || "https://api.openai.com/v1"}/audio/transcriptions`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${(env.OPENAI_API_KEY ?? "").trim()}`,
        },
        body: form,
        signal: AbortSignal.timeout(20_000),
      },
    );
  } catch (err) {
    throw new AIError("unavailable", "Speech service unreachable.", {
      cause: err,
    });
  }
  if (!res.ok) {
    // The upstream body can echo key fragments: it stays in the error, which
    // the route logs and never sends.
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new AIError(
      res.status === 401 || res.status === 403
        ? "auth"
        : res.status === 429
          ? "rate_limit"
          : "failed",
      `Speech HTTP ${res.status}: ${detail}`,
    );
  }
  const { text } = (await res.json()) as { text?: string };
  return (text ?? "").trim();
}

/** The actions one request asks for, in order; none when it asks for nothing. */
export async function interpret(
  utterance: string,
  context: IntentContext,
  env: AIEnv,
): Promise<IntentCall[]> {
  const prompt = buildIntentPrompt(utterance, context);
  const { content } = await complete({
    client: createClaude(env),
    model: aiModel(env),
    system: prompt.system,
    cacheSystem: true,
    messages: [{ role: "user", content: prompt.user }],
    tools: INTENT_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
    })) as CompleteOptions["tools"],
    // Someone is standing there waiting.
    effort: "low",
    maxTokens: 8000,
  });
  return readIntentCalls(content);
}
