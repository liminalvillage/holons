// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A redirect login (Telegram, an OIDC provider) from the native app. The round trip runs
// in the system browser — Telegram's pages, its cookies and passkeys work
// there, not in the app's webview — and comes back through the app's URL
// scheme with a sealed handoff the app redeems with a verifier it never let
// out (server half: @holons/auth-server native.ts).
//
// An emailed sign-in link takes the same road back. The app asks for the
// link with its challenge (`beginMagicLink`) and keeps the verifier in
// Preferences — the person leaves for their mail app and the app may be
// killed meanwhile. The link (https://<deploy>/auth/app#magic=…) opens the
// app as a universal / App Link; Splash redeems it and gets a handoff only
// this verifier opens (`redeemMagicHandoff`). Opened in a browser instead,
// the same page redeems it and offers "Open in the app": the app-scheme
// callback below, finished with the stored verifier.

import { sha256 } from "@noble/hashes/sha256";
import { Preferences } from "@capacitor/preferences";
import { MAGIC_LINK_TTL_S } from "@holons/core/auth";
import { apiFetch, apiUrl, setNativeSession } from "./api";

/** The app's URL scheme (= Capacitor appId; see capacitor.config.ts). */
export const APP_SCHEME = "it.rigenerativa.holons";
const CALLBACK = `${APP_SCHEME}://auth/callback`;

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

let pending: {
  verifier: string;
  settle: (ok: boolean, reason?: string) => void;
} | null = null;

const newVerifier = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const challengeOf = (verifier: string) =>
  b64url(sha256(new TextEncoder().encode(verifier)));

// --- Email magic link ---

const MAGIC_KEY = "holons_magic_verifier";

/**
 * Start an emailed sign-in: keep a fresh verifier (for as long as the link
 * lives) and return the challenge to send with POST /api/auth/email/start.
 */
export async function beginMagicLink(): Promise<string> {
  const verifier = newVerifier();
  const exp = Math.floor(Date.now() / 1000) + MAGIC_LINK_TTL_S + 60;
  await Preferences.set({
    key: MAGIC_KEY,
    value: JSON.stringify({ verifier, exp }),
  });
  return challengeOf(verifier);
}

/** The waiting magic-link verifier, used up by reading it. */
async function takeMagicVerifier(): Promise<string | null> {
  try {
    const raw = (await Preferences.get({ key: MAGIC_KEY })).value;
    await Preferences.remove({ key: MAGIC_KEY });
    const held = raw ? JSON.parse(raw) : null;
    return held &&
      typeof held.verifier === "string" &&
      held.exp * 1000 > Date.now()
      ? held.verifier
      : null;
  } catch {
    return null;
  }
}

/** Redeem a handoff with a verifier; true once the app holds the session. */
async function exchange(handoff: string, verifier: string): Promise<boolean> {
  const res = await apiFetch("/api/auth/native/exchange", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ handoff, verifier }),
  });
  if (!res.ok) return false;
  const { session } = await res.json();
  await setNativeSession(session);
  return true;
}

/**
 * Finish an emailed sign-in the app asked for: the handoff
 * /api/auth/email/verify returned for it, opened with the stored verifier.
 */
export async function redeemMagicHandoff(handoff: string): Promise<boolean> {
  const verifier = await takeMagicVerifier();
  return !!verifier && (await exchange(handoff, verifier));
}

/** Whether a deep link is a login coming back (platform.ts routes it here). */
export function isLoginCallback(url: string): boolean {
  return url.startsWith(CALLBACK);
}

/** Finish a login from its deep link. */
export async function completeLogin(url: string): Promise<void> {
  const waiting = pending;
  pending = null;
  try {
    const { Browser } = await import("@capacitor/browser");
    await Browser.close();
  } catch {
    /* Android closes the tab itself */
  }
  const q = new URL(url.replace(`${APP_SCHEME}://`, "https://app/"))
    .searchParams;
  const handoff = q.get("handoff");
  if (!waiting) {
    // No redirect login waiting: an emailed link redeemed in the browser,
    // sent on here by its "Open in the app" button.
    if (handoff && (await redeemMagicHandoff(handoff).catch(() => false)))
      window.location.reload();
    return;
  }
  if (!handoff) return waiting.settle(false, q.get("error") ?? "cancelled");
  try {
    if (!(await exchange(handoff, waiting.verifier)))
      return waiting.settle(false, "exchange refused");
    waiting.settle(true);
  } catch (err) {
    waiting.settle(false, String(err));
  }
}

/**
 * Run `loginPath` (e.g. "/api/auth/telegram/login", "/api/auth/oidc/google/login") in the system browser
 * and resolve once the app holds the session (true) or the person gave up.
 */
export async function nativeRedirectLogin(loginPath: string): Promise<boolean> {
  const verifier = newVerifier();
  const challenge = challengeOf(verifier);
  pending?.settle(false, "superseded");
  const done = new Promise<boolean>((resolve) => {
    pending = {
      verifier,
      settle: (ok, reason) => {
        pending = null;
        if (!ok && reason) console.warn(`[native login] ${reason}`);
        resolve(ok);
      },
    };
  });
  const sep = loginPath.includes("?") ? "&" : "?";
  const { Browser } = await import("@capacitor/browser");
  // Closing the browser without finishing: give up (the deep link, when it
  // comes, arrives before this on both platforms).
  const closed = await Browser.addListener("browserFinished", () => {
    setTimeout(() => pending?.settle(false), 1500);
  });
  await Browser.open({
    url: apiUrl(`${loginPath}${sep}native=${challenge}`),
    presentationStyle: "popover",
  });
  const ok = await done;
  void closed.remove();
  return ok;
}
