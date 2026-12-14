// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The kiosk's side of key-based membership: who is seated in a hub founded
// from a screen, who is asking to be, and the signer that lets this session
// answer. Meaning lives in @holons/core/holons (join requests are NIP-29
// kind-9021 events, seats are the signed `_members` log, a decline is the
// holon's own record — NIP-29 has no "decline" event); this module only
// hands it the session key.

import { get } from "svelte/store";
import { signerFromSecretKey, type NostrSigner } from "@holons/core/holosphere";
import {
  applyToHolon,
  approveJoin,
  declineJoin,
  joinReadiness,
  joinStanding,
  leaveHolon,
  removeSeat,
  watchJoinRequests,
  type JoinReadiness,
  type JoinRequest,
} from "@holons/core/holons";
import { dnaHash, readGenes, subscribeGenes } from "@holons/core/dna";
import { addHolonMember, removeHolonMember } from "@holons/core/protocol";
import type { Role } from "@holons/core/protocol";
import { resolveAppName } from "./config";
import { getHolosphere } from "./holosphere";
import { getSessionSecret, sessionKeyPub } from "./sessionKey";
import { currentUser } from "./auth";

export type { JoinRequest };

/** A join request with where it stands on the holon's DNA as it is now. */
export interface ReadiedRequest extends JoinRequest {
  readiness: JoinReadiness;
}

/** The adopted session key as a signer, or null when nobody's key is up. */
export function sessionSigner(): NostrSigner | null {
  const secret = getSessionSecret();
  return secret ? signerFromSecretKey(secret) : null;
}

const opts = () => ({ appName: resolveAppName() });

/**
 * Live join requests of `hub` still waiting (verified, newest per key,
 * without the seated keys and the declined asks), each with its readiness against the holon's DNA as it is now
 * (core `joinReadiness`): re-said whenever a request or a gene changes.
 */
export function watchRequests(
  hub: string,
  onChange: (requests: ReadiedRequest[]) => void,
): () => void {
  let stops: Array<() => void> = [];
  let stopped = false;
  let latest: JoinRequest[] = [];
  // undefined until the genes are read: `unknown`, never a guess.
  let current: string | null | undefined;
  const emit = () => {
    if (stopped) return;
    onChange(
      latest.map((r) => ({ ...r, readiness: joinReadiness(r, current) })),
    );
  };
  void getHolosphere().then((hs) => {
    if (stopped) return;
    stops = [
      watchJoinRequests(hs, hub, (r) => {
        latest = r;
        emit();
      }),
      subscribeGenes(hs, hub, (genes) => {
        current = dnaHash(genes);
        emit();
      }),
    ];
  });
  return () => {
    stopped = true;
    for (const stop of stops) stop();
  };
}

/** Seat a key. With a session key the NIP-29 companions go out too. */
export async function seat(
  hub: string,
  key: string,
  role: Role = "member",
  name?: string,
): Promise<string> {
  const hs = await getHolosphere();
  const signer = sessionSigner();
  return signer
    ? approveJoin(hs, hub, key, signer, { ...opts(), role, name })
    : addHolonMember(hs, hub, key, role);
}

/**
 * Decline a request: the holon's answer, written in the holon (core
 * `declineJoin`), so every admin's screen lets it go and the person reads
 * it. Counts only from an admin's key.
 */
export async function decline(
  hub: string,
  request: Pick<JoinRequest, "pubkey" | "eventId" | "at"> &
    Partial<Pick<JoinRequest, "reason" | "dna">>,
): Promise<void> {
  const hs = await getHolosphere();
  await declineJoin(hs, hub, request, {
    by: get(sessionKeyPub) ?? undefined,
  });
}

/** Unseat a key. */
export async function unseat(hub: string, key: string): Promise<string> {
  const hs = await getHolosphere();
  const signer = sessionSigner();
  return signer
    ? removeSeat(hs, hub, key, signer, opts())
    : removeHolonMember(hs, hub, key);
}

/**
 * Ask to join `hub` as the session key, agreeing to the DNA whose hash is
 * `acknowledged` (null: the holon showed none to agree to) — core's
 * `applyToHolon`, which refuses a hash that is not the DNA now
 * (`DnaChanged`). A Telegram login also names its Telegram id, so the bot of
 * a Telegram group can prove it and link a member of the group at once.
 * Remembered on this screen while the relay echoes it (see `askedFor`).
 */
export async function applyFor(
  hub: string,
  acknowledged: string | null,
  name: string,
): Promise<void> {
  const signer = sessionSigner();
  if (!signer) throw new Error("not logged in");
  const hs = await getHolosphere();
  const user = get(currentUser);
  const telegramId = user?.provider === "telegram" ? user.id : undefined;
  await applyToHolon(hs, hub, signer, {
    ...opts(),
    acknowledged,
    reason: name,
    telegramId,
  });
  markAsked(hub, signer.pubkey);
}

// ── Asked ──────────────────────────────────────────────────────────────────
//
// The signed kind-9021 on the relay is the fact: read it, and any tab or
// device remembers "request sent". A request just sent from this screen
// takes a moment to come back; meanwhile a fresh local mark bridges the gap
// so the screen does not offer "Ask to join" again.

const ASKED_KEY = "kiosk_asked_joins";
/** How long a local mark stands in for a request the relay has not echoed. */
const BRIDGE_MS = 2 * 60 * 1000;

function askedMarks(): Record<string, number> {
  try {
    const raw = JSON.parse(sessionStorage.getItem(ASKED_KEY) ?? "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

const askedMemory: Record<string, number> = {};

function markAsked(hub: string, pubkey: string): void {
  const mark = `${hub}|${pubkey.toLowerCase()}`;
  askedMemory[mark] = Date.now();
  try {
    sessionStorage.setItem(
      ASKED_KEY,
      JSON.stringify({ ...askedMarks(), [mark]: Date.now() }),
    );
  } catch {
    /* this screen's memory still has it */
  }
}

/** Where the session key's own ask to join a holon stands. */
export type MyAsk =
  | { status: "none" | "linked" | "declined" }
  | { status: "pending"; request: ReadiedRequest };

/**
 * The session key's ask to join `hub`, read from the relay (core
 * `joinStanding`): pending with its readiness against the holon's DNA as
 * it is now, linked, declined by the holon, or none. While a request sent
 * from this screen is still on its way back, a synthetic one stands in for
 * it (`eventId` empty) for about two minutes; after that only the relay
 * answers.
 */
export async function askedFor(hub: string, now = Date.now()): Promise<MyAsk> {
  const pub = get(sessionKeyPub);
  if (!pub) return { status: "none" };
  const hs = await getHolosphere();
  const [found, current] = await Promise.all([
    joinStanding(hs, hub, pub),
    readGenes(hs, hub).then(
      (genes) => dnaHash(genes),
      () => undefined,
    ),
  ]);
  if (found.status === "pending")
    return {
      status: "pending",
      request: {
        ...found.request,
        readiness: joinReadiness(found.request, current),
      },
    };
  const mark = `${hub}|${pub.toLowerCase()}`;
  const at = askedMemory[mark] ?? askedMarks()[mark];
  const fresh = typeof at === "number" && now - at < BRIDGE_MS;
  // An answer to an older ask says nothing of the one just sent from here.
  if (found.status !== "none" && !(fresh && at / 1000 > found.request.at))
    return { status: found.status };
  if (!fresh) return { status: "none" };
  // Sent from here a moment ago, and core refuses an ask on any DNA but the
  // current one: it carries the DNA as read now.
  return {
    status: "pending",
    request: {
      pubkey: pub.toLowerCase(),
      at: Math.floor(at / 1000),
      reason: "",
      eventId: "",
      holon: hub,
      readiness: joinReadiness({ dna: current ?? undefined }, current),
    },
  };
}

/** Say goodbye (a kind-9022); an ambassador takes the seat away. */
export async function leave(hub: string): Promise<boolean> {
  const signer = sessionSigner();
  if (!signer) return false;
  const hs = await getHolosphere();
  await leaveHolon(hs, hub, signer, opts());
  return true;
}
