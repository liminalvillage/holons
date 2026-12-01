// SPDX-License-Identifier: AGPL-3.0-or-later
//
// People asking to be linked to this board's holon, waiting for its admins.
// A holon with no Telegram group has no bot to post the ask anywhere, so the
// screen itself must say so: this module keeps the list current for the
// bound board, and the account button, the gear and Settings → Members all
// read it. Followed only while this key could answer (the `members`
// capability — the layout decides), so nobody else is shown a badge.
// Meaning (which requests count, who is already linked) is core's
// (`watchJoinRequests`, via $lib/hubmembers).

import { writable } from "svelte/store";
import { isHolonId, isTelegramChatId } from "@holons/core/protocol";
import { decline, watchRequests, type ReadiedRequest } from "./hubmembers";

/** The pending asks of the bound board — empty unless this key can answer them. */
export const joinAsks = writable<ReadiedRequest[]>([]);

type Watch = typeof watchRequests;

let boundKey = "";
let stopBound: (() => void) | null = null;

/**
 * Follow `holon`'s join requests while this key may answer them; anyone
 * else sees none. Idempotent per (holon, canAnswer). Only holons that keep
 * a members log are asked (a keyed holon or a Telegram chat).
 */
export function bindJoinAsks(
  holon: string | null,
  canAnswer: boolean,
  watch: Watch = watchRequests,
): void {
  const key =
    holon && canAnswer && (isHolonId(holon) || isTelegramChatId(holon))
      ? holon
      : "";
  if (key === boundKey) return;
  boundKey = key;
  stopBound?.();
  stopBound = null;
  joinAsks.set([]);
  if (!key) return;
  stopBound = watch(key, (list) => {
    if (boundKey === key) joinAsks.set(list);
  });
}

/** An ask was answered here (linked): it no longer waits. */
export function settleJoinAsk(pubkey: string): void {
  joinAsks.update((l) => l.filter((r) => r.pubkey !== pubkey));
}

/**
 * Decline an ask: the holon's answer, kept in the holon — it leaves every
 * admin's screen, not only this one. Throws when it could not be written
 * (the ask then stays).
 */
export async function declineJoinAsk(
  holon: string,
  request: ReadiedRequest,
  say: typeof decline = decline,
): Promise<void> {
  await say(holon, request);
  settleJoinAsk(request.pubkey);
}
