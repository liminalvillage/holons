// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// One's own name, kept on this device until the relays hold it. What a
// person typed is written here first and shown at once; publishing it (their
// kind 0, by core's `ensureOwnName`) may have to wait for a relay, and is
// tried again quietly until one shows the name — then the note is dropped.
// Nothing here decides which name wins: that is core's rule.
//
// Only the bookkeeping lives in this file (the note and when to try again),
// so it can be specced without a browser.

import {
  cleanOwnName,
  type OwnNameMode,
  type ProfilePatch,
} from "@holons/core/identity";

export const MY_NAME_KEY = "flows_my_name";
/** Keys asked for a name once already ("Not now"): the light prompt stays away. */
export const NAME_ASKED_KEY = "flows_name_asked";

export type NamePatch = Pick<
  ProfilePatch,
  "first_name" | "last_name" | "username"
>;

/** A name waiting to be published for the key it is filed under. */
export interface PendingName {
  patch: NamePatch;
  /** `set`: typed by the person, it wins. `fill`: only when none is published. */
  mode: OwnNameMode;
  /** When it was given (ms epoch). */
  at: number;
}

const HEX64 = /^[0-9a-f]{64}$/;

/** The name a note shows as, or '' when it names nobody. */
export function pendingShown(
  pending: PendingName | null | undefined,
  pubkey: string,
): string {
  if (!pending) return "";
  return cleanOwnName(
    [pending.patch.first_name, pending.patch.last_name]
      .filter((s) => typeof s === "string" && s.trim())
      .join(" "),
    pubkey,
  );
}

/** Read the notes kept on this device; junk is dropped. */
export function parsePendingNames(
  raw: string | null,
): Record<string, PendingName> {
  const out: Record<string, PendingName> = {};
  if (!raw) return out;
  try {
    const doc = JSON.parse(raw);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return out;
    for (const [key, value] of Object.entries(doc)) {
      const v = value as Partial<PendingName> | null;
      if (!HEX64.test(key) || !v || typeof v !== "object") continue;
      const p = v.patch as NamePatch | undefined;
      if (!p || typeof p !== "object" || typeof p.first_name !== "string")
        continue;
      const note: PendingName = {
        patch: {
          first_name: p.first_name,
          ...(typeof p.last_name === "string"
            ? { last_name: p.last_name }
            : {}),
          ...(typeof p.username === "string" ? { username: p.username } : {}),
        },
        mode: v.mode === "fill" ? "fill" : "set",
        at: typeof v.at === "number" && Number.isFinite(v.at) ? v.at : 0,
      };
      if (pendingShown(note, key)) out[key] = note;
    }
  } catch {
    /* unreadable: nothing was kept */
  }
  return out;
}

/**
 * File `patch` for `pubkey`. A name the person set is never replaced by one
 * only brought along: what they typed waits its turn.
 */
export function withPendingName(
  all: Record<string, PendingName>,
  pubkey: string,
  patch: NamePatch,
  mode: OwnNameMode,
  now = Date.now(),
): Record<string, PendingName> {
  const key = pubkey.toLowerCase();
  const note: PendingName = { patch, mode, at: now };
  if (!HEX64.test(key) || !pendingShown(note, key)) return all;
  if (mode === "fill" && all[key]?.mode === "set") return all;
  return { ...all, [key]: note };
}

/** How long to wait before the next try, by how many have failed. */
export const NAME_RETRY_MS = [4_000, 15_000, 60_000, 300_000] as const;
export function nameRetryDelay(failed: number): number {
  return NAME_RETRY_MS[
    Math.min(Math.max(0, Math.floor(failed)), NAME_RETRY_MS.length - 1)
  ];
}
