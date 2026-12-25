// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One press of the talk button: what was said goes to the server with what
// the speaker can see, the actions it asks for come back, and each is staged
// for the person to accept (plan.ts). Nothing is said back. The answer is the
// proposals on screen, or the view that was asked for.
//
// Requests run one after another, so a second message sent while the first is
// still being understood builds on it instead of cutting it off.

import { get } from "svelte/store";
import {
  DISCARD,
  INTENT_LIMITS,
  NAVIGATE,
  type IntentCall,
  type IntentContext,
  type IntentTask,
} from "@holons/core/actions";
import { questSchedule, type Quest } from "@holons/core/tasks";
import { bookingStatus } from "@holons/core/library";
import { userName } from "@holons/core/identity";
import {
  activeTab,
  holonId,
  rawLibrary,
  selection,
  selectTab,
  visibleTabs,
} from "$lib/stores";
import { currentUser } from "$lib/auth";
import { toPeople } from "$lib/data";
import { affirmativeLang, holonLang, langMode, tr } from "$lib/i18n";
import { loadMembers } from "$lib/members";
import { apiFetch } from "$lib/native/api";
import {
  addNote,
  beginRequest,
  discard,
  discardTitled,
  lastStagedTaskId,
  openQuests,
  openTaskId,
  pendingLines,
  plan,
  propose,
  shareableHolons,
} from "./plan";

export const VOICE_ROUTE = "/api/ai/voice";

/** "It" and "Anna instead" reach back this far, and never to someone else. */
const MEMORY_MS = 5 * 60_000;
const MEMORY_REQUESTS = 4;
let earlier: string[] = [];
let memory = { holon: "", speaker: "", at: 0 };

const pad = (n: number): string => String(n).padStart(2, "0");
const stamp = (d: Date, clock: boolean, sep = " "): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
  (clock ? `${sep}${pad(d.getHours())}:${pad(d.getMinutes())}` : "");

function asIntentTask(q: Quest): IntentTask {
  const s = questSchedule(q);
  return {
    id: String(q.id ?? ""),
    title: q.title,
    when: s.start ? stamp(s.start, !s.allDay) : undefined,
    event: q.type === "event" || undefined,
    people: toPeople(q.participants).map((p) => p.name),
  };
}

/** Nearest in time first, so what is cut from a long list is the far end. */
function byNearness(a: Quest, b: Quest): number {
  const far = (q: Quest) => {
    const at = questSchedule(q).start?.getTime();
    return at == null ? 7 * 86_400_000 : Math.abs(at - Date.now());
  };
  return far(a) - far(b);
}

/** Forget what "it" was when the hub, the speaker or the moment changed. */
function refreshMemory(): void {
  const now = {
    holon: get(holonId) ?? "",
    speaker: String(get(currentUser)?.id ?? ""),
    at: Date.now(),
  };
  const moved = now.holon !== memory.holon || now.speaker !== memory.speaker;
  const stale = now.at - memory.at > MEMORY_MS && !pendingLines().length;
  if (moved || stale) {
    earlier = [];
    lastStagedTaskId.set(null);
  }
  memory = now;
}

async function gatherContext(): Promise<IntentContext> {
  const now = new Date();
  const user = get(currentUser);
  const quests = openQuests().sort(byNearness);
  const named = (id: string | null) => {
    const q = id && quests.find((x) => String(x.id ?? "") === id);
    return q ? { id: String(q.id), title: q.title } : null;
  };
  const sel = get(selection);
  const members = await loadMembers(get(holonId) ?? undefined);
  return {
    now: stamp(now, true, "T"),
    weekday: now.toLocaleDateString("en", { weekday: "long" }),
    speaker: user ? userName(user, { at: true }) : undefined,
    view: get(activeTab),
    views: get(visibleTabs).map((t) => t.id),
    tasks: quests.slice(0, INTENT_LIMITS.tasks).map(asIntentTask),
    items: get(rawLibrary)
      .slice(0, INTENT_LIMITS.items)
      .map((it) => {
        const { state, booking } = bookingStatus(it);
        return {
          id: String(it.id ?? ""),
          title: String(it.description || it.id || ""),
          out:
            state === "available" ? undefined : booking?.borrower || "someone",
        };
      }),
    members: members.map((m) => ({
      id: String(m.id),
      title: userName(m, { at: true }),
    })),
    holons: (await shareableHolons()).map((h) => h.name ?? h.id),
    focus: named(get(lastStagedTaskId)),
    open:
      sel?.kind === "thing"
        ? {
            id: String(sel.item.id ?? ""),
            title: String(sel.item.description ?? ""),
          }
        : named(openTaskId()),
    pending: pendingLines(),
    earlier,
  };
}

/** Carry out one call: the screen's own right away, the rest as proposals. */
async function run(call: IntentCall, heard: string): Promise<string | null> {
  if (call.name === NAVIGATE) {
    const view = String(call.input.view ?? "");
    const tab = get(visibleTabs).find((t) => t.id === view);
    if (!tab) return null;
    selectTab(tab.id);
    return `opened ${view}`;
  }
  if (call.name === DISCARD) {
    const title = String(call.input.title ?? "").trim();
    const n = title ? discardTitled(title) : discard();
    return n ? "dropped the proposal" : null;
  }
  return propose(call, heard);
}

export type Spoken = { audio: Blob } | { text: string };

async function request(said: Spoken): Promise<void> {
  refreshMemory();
  const form = new FormData();
  if ("audio" in said) form.append("audio", said.audio, "utterance.wav");
  else form.append("text", said.text);
  form.append("context", JSON.stringify(await gatherContext()));
  // A hint only when the language is known for sure; a visitor speaking
  // another one must still be understood.
  const lang = affirmativeLang(get(langMode), get(holonLang));
  if (lang) form.append("lang", lang);

  let res: Response;
  try {
    res = await apiFetch(VOICE_ROUTE, { method: "POST", body: form });
  } catch {
    beginRequest("");
    return addNote({ kind: "failed", message: tr("voice.serviceUnreachable") });
  }
  if (!res.ok) {
    beginRequest("");
    if (res.status === 401) return addNote({ kind: "login" });
    if (res.status === 429)
      return addNote({ kind: "failed", message: tr("voice.busy") });
    const body = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    return addNote({
      kind: "failed",
      message: body?.error ?? tr("voice.serviceUnreachable"),
    });
  }
  const { heard, calls } = (await res.json()) as {
    heard: string;
    calls: IntentCall[];
  };
  if (!heard) return; // nobody spoke

  beginRequest(heard);
  const did: string[] = [];
  for (const call of calls) {
    const line = await run(call, heard);
    if (line) did.push(line);
  }
  if (!did.length && !get(plan).notes.length)
    addNote({ kind: pendingLines().length ? "waiting" : "nothing" });
  earlier = [
    ...earlier.slice(1 - MEMORY_REQUESTS),
    `"${heard}": ${did.join("; ") || "nothing proposed"}`,
  ];
}

let queue: Promise<void> = Promise.resolve();

/** Send one message. Resolves once its proposals are on screen. */
export function send(said: Spoken): Promise<void> {
  const mine = queue.then(() => request(said));
  queue = mine.catch(() => {});
  return mine;
}
