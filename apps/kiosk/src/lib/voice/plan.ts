// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the talk button proposed: every change it asked for is STAGED here,
// and nothing reaches Holosphere until the person accepts it. Resolution
// ("it", "Marco", "at two") and the preview come from @holons/core/actions;
// this module supplies the kiosk's context — the live tasks and library, the
// roster, the open card, who is logged in — and, on accept, the kiosk's own
// write paths (identity-aware writer with owner-holon targeting, the
// speaker's own Telegram DM after a join, the completion flow with its
// accounting, the lending flow with its credits).
//
// What could not be proposed is a note beside the changes: a choice to tap
// when several records fit, or one line saying why nothing changed.

import { derived, get, writable } from "svelte/store";
import {
  amendChange,
  applyChange,
  describeChange,
  emptyChangeset,
  isAction,
  mergeChange,
  projectQuests,
  removeChange,
  resolveAction,
  stageOnHolon,
  type ApplyPorts,
  type Changeset,
  type IntentCall,
  type RefusalCode,
  type ResolvedAction,
  type ResolveField,
  type StagedChange,
} from "@holons/core/actions";
import {
  bookItem,
  recordBorrowAccounting,
  recordReturnAccounting,
  returnItem,
} from "@holons/core/library";
import {
  isAgendaQuest,
  questSchedule,
  type Quest,
  type QuestParticipant,
} from "@holons/core/tasks";
import { lock, share, unlock, unshare } from "@holons/core/privacy";
import { getFederationSnapshot } from "@holons/core/federation";
import {
  holonId,
  holonName,
  partnerNames,
  rawLibrary,
  rawQuests,
  rotationHold,
  selection,
} from "$lib/stores";
import { borrowActor, currentUser } from "$lib/auth";
import { getHolosphere, getLibraryDb, getWriter } from "$lib/holosphere";
import { loadMembers } from "$lib/members";
import { person, refreshQuestMessages, type TgUser } from "$lib/membership";
import { recordCompletion } from "$lib/complete";

export type NoteKind =
  /** Several records fit: `candidates` are there to tap. */
  | "choose"
  /** Nothing is called what was said (`ref`). */
  | "missing"
  /** The request asked for no change. */
  | "nothing"
  /** Nor did it, with proposals waiting: a spoken "yes" accepts nothing. */
  | "waiting"
  /** Nobody is logged in. */
  | "login"
  /** The service failed (`message`). */
  | "failed"
  | RefusalCode;

export interface VoiceNote {
  id: number;
  kind: NoteKind;
  field?: ResolveField;
  ref?: string;
  title?: string;
  who?: string;
  message?: string;
  candidates?: Array<{ id: string; title: string }>;
  /** What the choice decides: every call that hangs on it. */
  calls?: IntentCall[];
}

export interface VoicePlan {
  /** The words of the last request, as they were understood. */
  heard: string;
  changeset: Changeset;
  notes: VoiceNote[];
  /** Changes being written right now. */
  applying: ReadonlySet<string>;
  /** Why a change was refused when it was accepted. */
  errors: Readonly<Record<string, string>>;
}

const empty = (): VoicePlan => ({
  heard: "",
  changeset: emptyChangeset(),
  notes: [],
  applying: new Set(),
  errors: {},
});

export const plan = writable<VoicePlan>(empty());
export const panelOpen = writable(false);
/** The task the last change was about: what "it" most likely means. */
export const lastStagedTaskId = writable<string | null>(null);

/** How long an untouched panel stays before it folds into its pill. */
const FOLD_MS = 120_000;
/** How long a panel that only says why nothing changed stays. */
const BRIEF_MS = 8_000;
let foldTimer: ReturnType<typeof setTimeout> | null = null;

/** Notes that ask for a tap, as opposed to ones that only inform. */
export const asks = (n: VoiceNote): boolean =>
  n.kind === "choose" || n.kind === "login";

/** What still waits for the person: the count on the folded panel's pill. */
export const waiting = derived(
  plan,
  (p) => p.changeset.changes.length + p.notes.filter(asks).length,
);

// An open panel holds the kiosk's auto-rotation like an open card does. One
// nobody touches folds away, so a walked-off screen starts turning again; the
// proposals stay behind the pill.
export function touch(): void {
  if (foldTimer) clearTimeout(foldTimer);
  foldTimer = get(panelOpen)
    ? setTimeout(
        () => (get(waiting) ? panelOpen.set(false) : discard()),
        get(waiting) ? FOLD_MS : BRIEF_MS,
      )
    : null;
}

// Proposals belong to the hub and the person they were made for.
let owner = "";
derived([holonId, currentUser], ([$hid, $user]) =>
  $user ? `${$hid}|${$user.id}` : "",
).subscribe((now) => {
  if (owner && now !== owner) {
    discard();
    lastStagedTaskId.set(null);
  }
  owner = now;
});

const changes = (): StagedChange[] => get(plan).changeset.changes;
panelOpen.subscribe((open) => {
  rotationHold.set(open);
  touch();
});
plan.subscribe(touch);

const setChangeset = (changeset: Changeset): void =>
  plan.update((p) => ({ ...p, changeset }));

/** Nothing left to decide: the panel goes. */
function closeIfDone(): void {
  const p = get(plan);
  if (!p.changeset.changes.length && !p.notes.length) panelOpen.set(false);
}

// ── What the speaker can mean ───────────────────────────────────────────────

const DAY_MS = 86_400_000;

/**
 * The tasks and events a request can be about, as they will look once the
 * proposals are accepted: what is still open, not the year of finished chores
 * with the same titles, nor the offers and needs that share the lens. The
 * card open on screen always counts.
 */
export function openQuests(): Quest[] {
  const open = openTaskId();
  const cutoff = Date.now() - 2 * DAY_MS;
  return projectQuests(get(rawQuests), get(plan).changeset).filter((q) => {
    if (!isAgendaQuest(q)) return false;
    if (String(q.id ?? "") === open) return true;
    if (q.status === "completed" || q.status === "stopped") return false;
    if (q.type !== "event" || q.frequency) return true;
    const s = questSchedule(q);
    return !s.start || (s.end ?? s.start).getTime() > cutoff;
  });
}

export function openTaskId(): string | null {
  const sel = get(selection);
  return sel && sel.kind !== "thing" ? String(sel.quest.id ?? "") : null;
}

function openItemId(): string | null {
  const sel = get(selection);
  return sel?.kind === "thing" ? String(sel.item.id ?? "") : null;
}

/** The holons a card may be shared with by name: this hub's partners. */
export async function shareableHolons(): Promise<
  Array<{ id: string; name?: string }>
> {
  try {
    const fed = await getFederationSnapshot(
      await getHolosphere(),
      get(holonId) ?? "",
    );
    const names = get(partnerNames);
    return fed.federated.map((id) => ({
      id,
      name: names[id] ?? fed.partnerNames[id] ?? id,
    }));
  } catch {
    return [];
  }
}

// ── Proposing ───────────────────────────────────────────────────────────────

/** A new request: its words, and a clean slate for what could not be done. */
export function beginRequest(heard: string): void {
  plan.update((p) => ({ ...p, heard, notes: [], errors: {} }));
}

let noteId = 0;
export function addNote(note: Omit<VoiceNote, "id">): void {
  plan.update((p) => {
    // Two calls that hang on the same question ask it once.
    const twin = p.notes.find(
      (n) =>
        n.kind === note.kind &&
        n.field === note.field &&
        n.ref === note.ref &&
        n.title === note.title &&
        n.who === note.who &&
        ids(n) === ids(note),
    );
    if (!twin) return { ...p, notes: [...p.notes, { ...note, id: ++noteId }] };
    const calls = [...(twin.calls ?? []), ...(note.calls ?? [])];
    return {
      ...p,
      notes: p.notes.map((n) => (n === twin ? { ...n, calls } : n)),
    };
  });
  panelOpen.set(true);
}
const ids = (n: Pick<VoiceNote, "candidates">): string =>
  (n.candidates ?? []).map((c) => c.id).join();

export function dismissNote(id: number): void {
  plan.update((p) => ({ ...p, notes: p.notes.filter((n) => n.id !== id) }));
  closeIfDone();
}

/**
 * Stage one call. Returns the line that describes what it became, or null
 * when it became a note.
 */
export async function propose(
  call: IntentCall,
  heard: string,
): Promise<string | null> {
  const hid = get(holonId);
  if (!hid || !isAction(call.name)) return null;
  const user = get(currentUser);
  if (!user) {
    addNote({ kind: "login" });
    return null;
  }
  const outcome = resolveAction(call, {
    holonId: hid,
    utterance: heard,
    quests: openQuests(),
    users: await loadMembers(hid),
    items: get(rawLibrary),
    holons: call.input.withHolon ? await shareableHolons() : [],
    actor: person(user as TgUser),
    focus: {
      lastStagedTaskId: get(lastStagedTaskId),
      openTaskId: openTaskId(),
      openItemId: openItemId(),
    },
  });
  switch (outcome.kind) {
    case "ambiguous":
      addNote({
        kind: "choose",
        field: outcome.field,
        candidates: outcome.candidates,
        calls: [call],
      });
      return null;
    case "not_found":
      addNote({ kind: "missing", field: outcome.field, ref: outcome.ref });
      return null;
    case "invalid":
      // A call with nothing usable in it: the request said no more than that.
      addNote({ kind: "nothing" });
      return null;
  }

  const staged = await stageOnHolon(await getHolosphere(), outcome.resolved);
  if ("error" in staged) {
    const same = await alreadyProposed(outcome.resolved, staged.code);
    if (same) return describeChange(same);
    addNote({ kind: staged.code, title: staged.title, who: staged.who });
    return null;
  }

  const { change } = staged;
  setChangeset(mergeChange(get(plan).changeset, change));
  if (change.lens === "quests") lastStagedTaskId.set(change.localId);
  panelOpen.set(true);
  return describeChange(change);
}

/**
 * The waiting proposal that already does what is asked again, if that is why
 * it was refused: on the card as stored, the same request would still count.
 */
const ALREADY = new Set<RefusalCode>([
  "no_change",
  "already_in",
  "already_host",
  "completed",
]);
async function alreadyProposed(
  resolved: ResolvedAction,
  code: RefusalCode,
): Promise<StagedChange | undefined> {
  if (!("quest" in resolved)) return undefined;
  const id = String(resolved.quest.id ?? "");
  const proposed = changes().find((c) => c.localId === id);
  if (!proposed) return undefined;
  const stored = get(rawQuests).find((q) => String(q.id ?? "") === id);
  // Still being created: only "that is so already" means it is on screen.
  if (!stored) return ALREADY.has(code) ? proposed : undefined;
  const again = await stageOnHolon(await getHolosphere(), {
    ...resolved,
    quest: stored,
  });
  return "change" in again ? proposed : undefined;
}

const CHOICE_KEY = {
  task: "taskId",
  item: "itemId",
  holon: "withHolon",
} as const;

/** The person tapped the record they meant: the waiting calls go on with it. */
export async function choose(note: VoiceNote, id: string): Promise<void> {
  const heard = get(plan).heard;
  plan.update((p) => ({
    ...p,
    notes: p.notes.filter((n) => n.id !== note.id),
  }));
  for (const call of note.calls ?? []) {
    const { taskIds: _several, ...input } = call.input;
    if (note.field === "user") {
      await propose(
        { name: call.name, input: { ...input, user: { id } } },
        heard,
      );
    } else {
      const key = CHOICE_KEY[note.field ?? "task"];
      // Chosen by hand: the words no longer decide which record is meant.
      await propose({ name: call.name, input: { ...input, [key]: id } }, "");
    }
  }
  closeIfDone();
}

// ── Changing and dropping a proposal ────────────────────────────────────────

/** The person corrected a proposal's fields in the panel. */
export function amend(
  id: string,
  fields: Parameters<typeof amendChange>[2],
): void {
  setChangeset(amendChange(get(plan).changeset, id, fields));
  closeIfDone();
}

/**
 * The people on a proposal, as the panel's picker left them: whoever appeared
 * is staged in, whoever went is staged out, and the merge settles the rest.
 */
export async function setPeople(
  change: StagedChange,
  role: "participant" | "host",
  before: QuestParticipant[],
  after: QuestParticipant[],
): Promise<void> {
  const quest = openQuests().find((q) => String(q.id ?? "") === change.localId);
  if (!quest) return;
  const has = (list: QuestParticipant[], p: QuestParticipant) =>
    list.some((x) => String(x.id) === String(p.id));
  const steps = [
    ...before.filter((p) => !has(after, p)).map((p) => ["remove", p] as const),
    ...after.filter((p) => !has(before, p)).map((p) => ["add", p] as const),
  ];
  for (const [verb, who] of steps) {
    const staged = await stageOnHolon(await getHolosphere(), {
      name: `task_${verb}_${role}`,
      holon: change.holon,
      quest,
      user: who,
    });
    if ("change" in staged)
      setChangeset(mergeChange(get(plan).changeset, staged.change));
  }
  closeIfDone();
}

/** Drop one proposal, or all of them and the notes. */
export function discard(id?: string): number {
  const n = id ? 1 : changes().length;
  if (id) setChangeset(removeChange(get(plan).changeset, id));
  else plan.set(empty());
  closeIfDone();
  return n;
}

/** Drop the proposals about a record, by the words of its title. */
export function discardTitled(ref: string): number {
  const r = ref.trim().toLowerCase();
  const hit = changes().filter((c) => c.title.toLowerCase().includes(r));
  for (const c of hit) discard(c.id);
  return hit.length;
}

// ── Accepting ───────────────────────────────────────────────────────────────

function kioskPorts(actor: TgUser): ApplyPorts {
  return {
    // Lock / share a card: core resolves the holon to its readers and hands
    // the keys out; nothing here touches one.
    privacy: async (holon, lens, key, op) => {
      const hs = await getHolosphere();
      const scope = { holon, lens, item: key };
      switch (op.verb) {
        case "lock":
          await lock(hs, scope);
          break;
        case "unlock":
          await unlock(hs, scope);
          break;
        case "share":
          if (!op.withHolon) return false;
          await share(hs, scope, op.withHolon.id);
          break;
        case "unshare":
          if (!op.withHolon) return false;
          await unshare(hs, scope, op.withHolon.id);
          break;
      }
      window.dispatchEvent(new CustomEvent("kiosk:privacy-changed"));
      return true;
    },
    // The same steps as a tapped borrow or return (DetailModal), credits
    // included.
    loan: async (holon, key, op) => {
      const db = await getLibraryDb();
      const who = borrowActor() ?? op.actor;
      if (op.verb === "borrow") {
        const res = await bookItem(
          db,
          holon,
          key,
          who,
          { start: op.start, end: op.end ?? "" },
          {
            actingHolon: get(holonId),
            actingHolonName: get(holonName) || null,
          },
        );
        if (!res.ok) return res.reason ?? "failed";
        if (res.item)
          await recordBorrowAccounting({ db }, holon, who, res.item);
        return null;
      }
      const res = await returnItem(db, holon, key, who);
      if (!res.ok) return res.reason ?? "failed";
      if (res.item) await recordReturnAccounting({ db }, holon, who, res.item);
      return null;
    },
    get: async (holon, lens, key) => {
      const hs = await getHolosphere();
      return ((await hs.get(holon, lens, key)) as Quest | null) ?? null;
    },
    put: async (holon, lens, record) => {
      const writer = await getWriter(holon);
      return writer.put(lens, record);
    },
    complete: async (holon, task, completer: QuestParticipant) =>
      (await recordCompletion(holon, task, completer.id ?? actor.id)).ok,
    afterParticipants: async (holon, updated, user) => {
      // The quest's Telegram messages re-render exactly as after a tapped
      // toggle: core names the chats, the proxy lets the speaker ask for the
      // group's and their own.
      await refreshQuestMessages({
        holon,
        quest: updated,
        touched: [user.id],
        questId: String(updated.id),
        user: actor,
      });
    },
  };
}

/**
 * Write one proposal, or all of them in the order they were made. What landed
 * leaves the panel; what was refused stays, saying why.
 */
export async function accept(id?: string): Promise<void> {
  const user = get(currentUser);
  if (!user) return addNote({ kind: "login" });
  const { applying } = get(plan);
  const picked = changes().filter(
    (c) => (!id || c.id === id) && !applying.has(c.id),
  );
  plan.update((p) => ({
    ...p,
    applying: new Set([...p.applying, ...picked.map((c) => c.id)]),
    errors: {},
  }));
  const ports = kioskPorts(user as TgUser);
  for (const change of picked) {
    const out = await applyChange(change, ports);
    plan.update((p) => {
      const still = new Set(p.applying);
      still.delete(change.id);
      return {
        ...p,
        applying: still,
        changeset: out.ok ? removeChange(p.changeset, change.id) : p.changeset,
        errors: out.ok
          ? p.errors
          : { ...p.errors, [change.id]: out.error ?? "failed" },
      };
    });
  }
  // With nothing left to accept, only an open question keeps the panel.
  if (!changes().length)
    plan.update((p) => ({ ...p, notes: p.notes.filter(asks) }));
  closeIfDone();
}

/** One line per waiting proposal, so a follow-up refines instead of repeats. */
export function pendingLines(): string[] {
  return changes().map((c) => `${c.localId} | ${describeChange(c)}`);
}
