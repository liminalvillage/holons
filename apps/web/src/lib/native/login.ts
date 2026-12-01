// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A redirect login (Telegram, an OIDC provider) from the native app. The round trip runs
// in the system browser — Telegram's pages, its cookies and passkeys work
// there, not in the app's webview — and comes back through the app's URL
// scheme with a sealed handoff the app redeems with a verifier it never let
// out (server half: @holons/auth-server native.ts).

import { sha256 } from "@noble/hashes/sha256";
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
  if (!waiting) return;
  const q = new URL(url.replace(`${APP_SCHEME}://`, "https://app/"))
    .searchParams;
  const handoff = q.get("handoff");
  if (!handoff) return waiting.settle(false, q.get("error") ?? "cancelled");
  try {
    const res = await apiFetch("/api/auth/native/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handoff, verifier: waiting.verifier }),
    });
    if (!res.ok) return waiting.settle(false, `exchange ${res.status}`);
    const { session } = await res.json();
    await setNativeSession(session);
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
  const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = b64url(verifierBytes);
  const challenge = b64url(sha256(new TextEncoder().encode(verifier)));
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
