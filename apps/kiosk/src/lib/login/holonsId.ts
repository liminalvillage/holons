// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Sign in with Holons ID (`apps/id`, VITE_HOLONS_ID_URL): an email code,
// Google, Telegram or a chat app proves who the person is there, and their
// key comes back sealed to a key this tab made. From then on it is a key on
// this device for this visit (auth.ts `loginWithKey`, which also starts the
// server session through `/api/auth/key`), and the PIN may keep it.
//
// The trip itself is core's (`@holons/core/auth` holons-id.ts). This file
// keeps it in sessionStorage, sends the browser away and reads its return.
// The app shell does not use it yet: a phone has no page to come back to,
// and returns over a verified link (see KronOS `auth/holonsId.ts`).

import {
  beginHolonsIdTrip,
  finishHolonsIdTrip,
  holonsIdOrigin,
  HolonsIdError,
  readHolonsIdConfig as parseConfig,
  readHolonsIdReturn,
  tripFor,
  type HolonsIdConfig,
} from "@holons/core/auth";
import { isNative } from "$lib/native/api";
import { importNostrKey } from "./nostrKey";
import { AuthUiError, type ProviderLogin } from "./types";

const env = import.meta.env as Record<string, string | undefined>;
const TRIP = "holons_id_trip";

/** The Holons ID service this build signs people in with, if it names one. */
export function holonsIdBase(): string | null {
  return holonsIdOrigin(env.VITE_HOLONS_ID_URL);
}

/** This app as the service knows it (HOLONS_APP_CLIENTS there). The dashboard is `business`. */
export function holonsIdClient(): string {
  return "kiosk";
}

export function holonsIdAvailable(): boolean {
  return typeof window !== "undefined" && !isNative && !!holonsIdBase();
}

/** Where a person manages their sign-ins and saves their key. */
export function holonsIdAccountUrl(): string | null {
  const base = holonsIdBase();
  return base ? `${base}/account` : null;
}

let config: Promise<HolonsIdConfig | null> | null = null;

/** What the service offers this app, asked once per load. Null when it cannot be reached. */
export function loadHolonsIdConfig(): Promise<HolonsIdConfig | null> {
  return (config ??= (async () => {
    const base = holonsIdBase();
    if (!base || typeof window === "undefined") return null;
    try {
      const res = await fetch(
        `${base}/config?client_id=${encodeURIComponent(holonsIdClient())}`,
      );
      return res.ok ? parseConfig(await res.json()) : null;
    } catch {
      config = null; // offline: asked again next time
      return null;
    }
  })());
}

/** Leave for Holons ID. This page unloads; `finishHolonsId` picks up on return. */
export async function startHolonsId(
  opts: { email?: string; method?: string; lang?: string } = {},
): Promise<void> {
  const base = holonsIdBase();
  if (!base)
    throw new AuthUiError("Holons ID is not set up here.", "unsupported");
  const { trip, url } = await beginHolonsIdTrip({
    base,
    clientId: holonsIdClient(),
    redirectUri: `${location.origin}/`,
    back: location.pathname + location.search + location.hash,
    ...opts,
  });
  sessionStorage.setItem(TRIP, JSON.stringify(trip));
  location.assign(url);
}

const MESSAGES: Record<HolonsIdError["problem"], string> = {
  cancelled: "Sign-in was cancelled.",
  "has-identity": "That address already belongs to another identity.",
  "key-taken": "That key already belongs to another account.",
  failed: "Holons ID could not sign you in. Try again.",
};

/**
 * Finish a trip if this page is a return from one. Null when it is not, or
 * when the return names no trip this tab started: a code nobody here asked
 * for is dropped. The return's query is taken off the address either way.
 */
export async function finishHolonsId(): Promise<ProviderLogin | null> {
  if (typeof window === "undefined") return null;
  const returned = readHolonsIdReturn(location.href);
  if (!returned) return null;
  let raw: unknown = null;
  try {
    raw = JSON.parse(sessionStorage.getItem(TRIP) || "null");
  } catch {
    /* unreadable: no trip */
  }
  const trip = tripFor(raw, returned.state);
  const url = new URL(location.href);
  for (const k of ["code", "error", "state"]) url.searchParams.delete(k);
  history.replaceState(history.state, "", trip?.back || url);
  if (!trip) return null;
  sessionStorage.removeItem(TRIP);
  const base = holonsIdBase();
  if (!base) return null;
  try {
    const key = await finishHolonsIdTrip({
      base,
      clientId: holonsIdClient(),
      trip,
      returned,
    });
    const login = importNostrKey(key.secretKey);
    login.identity = {
      ...login.identity,
      label: key.name || key.email || login.identity.label,
    };
    return login;
  } catch (e) {
    const problem = e instanceof HolonsIdError ? e.problem : "failed";
    throw new AuthUiError(
      MESSAGES[problem],
      problem === "cancelled" ? "cancelled" : "failed",
    );
  }
}
