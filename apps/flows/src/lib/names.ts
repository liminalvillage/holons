// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// What people call themselves. A person seated under a bare key is an id on
// the map; the name they published for that key (their kind 0, read through
// core's `fetchProfiles`) is what every list and diagram should show instead.
// Asked once per key and visit, in one bounded query; nothing read is stored.
//
// A key that published no name can be given one by whoever seats it
// (`nameLocally`): kept on this device only, shown here until its holder
// names themselves — their own word always wins.
//
// One's own name is the same kind 0, written by its holder: `offerMyName`
// keeps what was typed on this device (`ownName.ts`), shows it at once, and
// publishes it by core's rule (`ensureOwnName`: a name typed for oneself
// wins, one only brought along never stands over a published one, every
// other profile field is kept) — again and again, quietly, until a relay
// shows it.
//
// A pot no map reaches yet — one a proposal would seat, one seated a moment
// ago — is an id too: `potNames` holds what the registry (else the pot's own
// settings) calls it, asked the same quiet way.

import {
  ensureOwnName,
  fetchProfiles,
  profileDisplayName,
  type OwnNameMode,
} from "@holons/core/identity";
import { registeredNames, signerFromSecretKey } from "@holons/core/holosphere";
import { derived, get, writable, type Readable } from "svelte/store";
import { getHolosphere } from "./holosphere";
import {
  MY_NAME_KEY,
  NAME_ASKED_KEY,
  nameRetryDelay,
  parsePendingNames,
  pendingShown,
  withPendingName,
  type NamePatch,
  type PendingName,
} from "./ownName";
import { getSessionSecret, sessionKeyPub } from "./sessionKey";

const HEX64 = /^[0-9a-f]{64}$/;
const LOCAL_KEY = "flows_person_names";
const LOCAL_MAX = 500;

/** The names given on this device to keys that had none. */
function readLocal(): Record<string, string> {
  try {
    const doc = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "{}");
    const out: Record<string, string> = {};
    for (const [key, name] of Object.entries(doc ?? {}))
      if (HEX64.test(key) && typeof name === "string" && name.trim())
        out[key] = name.trim();
    return out;
  } catch {
    return {};
  }
}

/** One's own names typed on this device that no relay has shown yet. */
function readPending(): Record<string, PendingName> {
  try {
    return parsePendingNames(localStorage.getItem(MY_NAME_KEY));
  } catch {
    return {};
  }
}
const pendingNames = writable<Record<string, PendingName>>(readPending());
function savePending(next: Record<string, PendingName>): void {
  pendingNames.set(next);
  try {
    if (Object.keys(next).length)
      localStorage.setItem(MY_NAME_KEY, JSON.stringify(next));
    else localStorage.removeItem(MY_NAME_KEY);
  } catch {
    /* private mode: the name lasts this visit, and is still published */
  }
}
const pendingShownAll = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(get(pendingNames))
      .map(([key, note]) => [key, pendingShown(note, key)] as const)
      .filter(([, name]) => name),
  );

/** Key (hex) → the name its holder published, else the one given on this device. */
export const personNames = writable<Record<string, string>>({
  ...readLocal(),
  ...pendingShownAll(),
});
/** Keys whose holder published a name: a local one does not stand over it. */
const published = new Set<string>();
/**
 * Key → whether its holder has published a name, for the keys asked about
 * this visit. A key not in here has not been answered for yet.
 */
export const nameAnswers = writable<Record<string, "named" | "unnamed">>({});

/**
 * Call a key by `name` on this device: for a person seated by key who has
 * published no name (yet). Empty takes the name back.
 */
export function nameLocally(key: string, name: string): void {
  const id = String(key ?? "").toLowerCase();
  if (!HEX64.test(id)) return;
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
  const local = readLocal();
  if (clean) local[id] = clean;
  else delete local[id];
  try {
    const kept = Object.entries(local).slice(-LOCAL_MAX);
    localStorage.setItem(LOCAL_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* private mode: the name lasts this visit */
  }
  if (published.has(id)) return;
  personNames.update((all) => {
    const next = { ...all };
    if (clean) next[id] = clean;
    else delete next[id];
    return next;
  });
}

const asked = new Set<string>();
/** Keys asked about in one visit: a map with more people than this names the first ones. */
const ASK_MAX = 400;

/** Learn the published names of these keys, if not asked before. Quiet. */
export async function learnNames(ids: Iterable<string>): Promise<void> {
  const fresh: string[] = [];
  for (const raw of ids) {
    const id = String(raw ?? "").toLowerCase();
    if (!HEX64.test(id) || asked.has(id) || asked.size >= ASK_MAX) continue;
    asked.add(id);
    fresh.push(id);
  }
  if (!fresh.length) return;
  try {
    const hs = (await getHolosphere()) as any;
    const found = await fetchProfiles(hs, fresh);
    const named: Record<string, string> = {};
    const answers: Record<string, "named" | "unnamed"> = {};
    // A name of one's own typed here and not yet out is the newer word.
    const waiting = get(pendingNames);
    for (const id of fresh) answers[id] = "unnamed";
    for (const [key, profile] of found) {
      const name = profileDisplayName(profile);
      if (!name) continue;
      answers[key] = "named";
      published.add(key);
      if (waiting[key]?.mode !== "set") named[key] = name;
    }
    if (Object.keys(named).length)
      personNames.update((all) => ({ ...all, ...named }));
    nameAnswers.update((all) => ({ ...all, ...answers }));
  } catch {
    // Unnamed for now: the short id stands. A later visit asks again.
    for (const id of fresh) asked.delete(id);
  }
}

/**
 * The name `pubkey` has published, asked now — for a key about to be signed
 * in with. '' when it has none, or no relay answered within `waitMs`.
 */
export async function lookupName(
  pubkey: string,
  waitMs = 5000,
): Promise<string> {
  const key = String(pubkey ?? "").toLowerCase();
  if (!HEX64.test(key)) return "";
  const read = (async () => {
    try {
      const hs = (await getHolosphere()) as any;
      const name = profileDisplayName(
        (await fetchProfiles(hs, [key])).get(key),
      );
      asked.add(key);
      if (name) {
        published.add(key);
        if (get(pendingNames)[key]?.mode !== "set")
          personNames.update((all) => ({ ...all, [key]: name }));
      }
      nameAnswers.update((all) => ({
        ...all,
        [key]: name ? "named" : "unnamed",
      }));
      return name;
    } catch {
      return "";
    }
  })();
  return Promise.race([
    read,
    new Promise<string>((done) => setTimeout(() => done(""), waitMs)),
  ]);
}

/** The name the relays turned out to hold for the key signed in with. */
export const ownName = writable<{ pubkey: string; name: string } | null>(null);

/**
 * The key signed in with has published no name and none is on its way: its
 * holder is asked for one. False until the relays have answered.
 */
export const needsName: Readable<boolean> = derived(
  [sessionKeyPub, nameAnswers, pendingNames],
  ([key, answers, waiting]) =>
    !!key &&
    answers[key.toLowerCase()] === "unnamed" &&
    !waiting[key.toLowerCase()],
);

/** Has this key's holder waved the light prompt off on this device? */
export function nameAsked(pubkey: string): boolean {
  try {
    return (localStorage.getItem(NAME_ASKED_KEY) ?? "")
      .split(",")
      .includes(pubkey.toLowerCase());
  } catch {
    return false;
  }
}

/** Note that the light prompt was waved off: it is not shown for this key again. */
export function noteNameAsked(pubkey: string): void {
  try {
    const all = new Set(
      (localStorage.getItem(NAME_ASKED_KEY) ?? "").split(",").filter(Boolean),
    );
    all.add(pubkey.toLowerCase());
    localStorage.setItem(NAME_ASKED_KEY, [...all].slice(-20).join(","));
  } catch {
    /* private mode: asked again next visit */
  }
}

/** Is any relay there to take a write? A plain socket opened and closed. */
async function relayReachable(hs: any, waitMs = 3000): Promise<boolean> {
  let urls: string[] = [];
  try {
    urls = hs.nostrRelays?.() ?? [];
  } catch {
    urls = [];
  }
  if (!urls.length) return false;
  if (typeof WebSocket === "undefined") return true;
  return new Promise<boolean>((done) => {
    let left = urls.length;
    let settled = false;
    const sockets: WebSocket[] = [];
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const ws of sockets) {
        try {
          ws.close();
        } catch {
          /* already gone */
        }
      }
      done(ok);
    };
    const timer = setTimeout(() => finish(false), waitMs);
    for (const url of urls) {
      try {
        const ws = new WebSocket(url);
        sockets.push(ws);
        ws.onopen = () => finish(true);
        ws.onerror = () => {
          if (--left <= 0) finish(false);
        };
      } catch {
        if (--left <= 0) finish(false);
      }
    }
  });
}

let flushing: Promise<void> | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let failed = 0;

function tryAgainLater(): void {
  if (retry) return;
  retry = setTimeout(() => {
    retry = null;
    void flushMyName();
  }, nameRetryDelay(failed++));
}

/**
 * Publish the name waiting for the key signed in with, if there is one.
 * Quiet, and safe to call at any time: with no relay to be reached nothing
 * is written (a blind write could not keep the rest of the profile) and it
 * is tried again later; once a relay shows the name the note is dropped.
 */
export function flushMyName(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    const secret = getSessionSecret();
    const key = get(sessionKeyPub)?.toLowerCase();
    const note = key ? get(pendingNames)[key] : null;
    if (!secret || !key || !note) return;
    try {
      const hs = (await getHolosphere()) as any;
      if (!(await relayReachable(hs))) return tryAgainLater();
      const out = await ensureOwnName(
        hs,
        signerFromSecretKey(secret),
        note.patch,
        {
          mode: note.mode,
        },
      );
      // Renamed again while this one was on its way: that one goes next.
      const current = get(pendingNames)[key];
      const superseded = !!current && current.at !== note.at;
      if (out.name && !superseded) {
        asked.add(key);
        published.add(key);
        personNames.update((all) => ({ ...all, [key]: out.name }));
        nameAnswers.update((all) => ({ ...all, [key]: "named" }));
        ownName.set({ pubkey: key, name: out.name });
      }
      if (superseded) return tryAgainLater();
      if (!out.confirmed) return tryAgainLater();
      failed = 0;
      const rest = { ...get(pendingNames) };
      delete rest[key];
      savePending(rest);
    } catch {
      tryAgainLater();
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

if (typeof window !== "undefined")
  window.addEventListener("online", () => {
    failed = 0;
    void flushMyName();
  });

/**
 * Give the key signed in with a name: kept on this device, shown at once
 * when it is the person's own word (`set`) or nothing better is known, and
 * published by core's rule. Never throws and never waits for a relay.
 */
export function offerMyName(
  pubkey: string,
  patch: NamePatch,
  mode: OwnNameMode,
): void {
  const key = String(pubkey ?? "").toLowerCase();
  const before = get(pendingNames);
  const next = withPendingName(before, key, patch, mode);
  if (next === before) return;
  savePending(next);
  const shown = pendingShown(next[key], key);
  if (mode === "set" || !published.has(key))
    personNames.update((all) => ({ ...all, [key]: shown }));
  failed = 0;
  if (retry) {
    clearTimeout(retry);
    retry = null;
  }
  void flushMyName();
}

/** Pot id → its name, for pots the map knows only by id. */
export const potNames = writable<Record<string, string>>({});
/** Pot id → when it was last asked about: an unnamed one is asked again later, not on every redraw. */
const potAsked = new Map<string, number>();
const POT_ASK_AGAIN_MS = 10_000;

/** Learn what these pots are called, from the registry, else from their own settings. Quiet. */
export async function learnPotNames(ids: Iterable<string>): Promise<void> {
  const now = Date.now();
  const fresh: string[] = [];
  for (const raw of ids) {
    const id = String(raw ?? "").trim();
    if (!id || HEX64.test(id.toLowerCase())) continue;
    if (now - (potAsked.get(id) ?? 0) < POT_ASK_AGAIN_MS) continue;
    if (potAsked.size >= ASK_MAX && !potAsked.has(id)) continue;
    potAsked.set(id, now);
    fresh.push(id);
  }
  if (!fresh.length) return;
  try {
    const hs = (await getHolosphere()) as any;
    const named = await registeredNames(hs, fresh);
    await Promise.all(
      fresh
        .filter((id) => !named[id])
        .map(async (id) => {
          try {
            const name = String(
              (await hs.get(id, "settings", id))?.name ?? "",
            ).trim();
            if (name) named[id] = name;
          } catch {
            /* unnamed for now */
          }
        }),
    );
    // Named: never asked again this visit.
    for (const id of Object.keys(named)) potAsked.set(id, Infinity);
    if (Object.keys(named).length)
      potNames.update((all) => ({ ...all, ...named }));
  } catch {
    /* the short id stands; asked again later */
  }
}
