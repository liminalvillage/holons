// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The one way the dashboard reaches its own server routes (/api/*).
//
// On the web the routes are same-origin: `apiUrl("/api/x")` is "/api/x" and
// the session rides in the httpOnly cookie, exactly as before. The native
// apps (Capacitor) are served from the device, so the routes live on the
// deploy named by VITE_API_BASE (https://dashboard.holons.io for the store build)
// and the session is a bearer token this module keeps — the webview would
// drop the deploy's cookie as a third-party one. The server half (CORS for
// the app origins, bearer read as the cookie) is in hooks.server.ts.

import { Capacitor } from "@capacitor/core";
// Static on purpose: a plugin proxy returned from an async function is
// awaited as a thenable, and the proxy never settles.
import { Preferences } from "@capacitor/preferences";
import { pictureUrl as corePictureUrl } from "@holons/core/media";

/** Running inside the iOS/Android app. */
export const isNative = Capacitor.isNativePlatform();

/** Where /api/* lives: "" (same origin) on the web, the deploy natively. */
export const API_BASE = String(import.meta.env.VITE_API_BASE ?? "").replace(
  /\/+$/,
  "",
);

/** Absolute (native) or same-origin (web) URL of a server route. */
export function apiUrl(path: string): string {
  return path.startsWith("/") ? API_BASE + path : path;
}

// --- The native session (bearer token) ---

const TOKEN_KEY = "holons_session";
let token: string | null = null;
let loaded: Promise<void> | null = null;

function load(): Promise<void> {
  if (!isNative) return Promise.resolve();
  return (loaded ??= (async () => {
    try {
      const raw = (await Preferences.get({ key: TOKEN_KEY })).value;
      const parsed = raw ? JSON.parse(raw) : null;
      token =
        parsed &&
        typeof parsed.token === "string" &&
        !(parsed.expiresAt * 1000 < Date.now())
          ? parsed.token
          : null;
    } catch {
      token = null;
    }
  })());
}

/** Keep (or, with null, drop) the native session token. */
export async function setNativeSession(
  session: { token: string; expiresAt: number } | null,
): Promise<void> {
  if (!isNative) return;
  await load();
  token = session?.token ?? null;
  try {
    if (session)
      await Preferences.set({ key: TOKEN_KEY, value: JSON.stringify(session) });
    else await Preferences.remove({ key: TOKEN_KEY });
  } catch {
    /* storage unavailable: the token lives for this run only */
  }
}

/**
 * fetch() for a server route: same-origin on the web; on the app, against
 * the deploy with the session as a bearer token.
 */
export async function apiFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  if (!isNative) return fetch(apiUrl(path), init);
  await load();
  const headers = new Headers(init.headers);
  if (token && !headers.has("Authorization"))
    headers.set("Authorization", `Bearer ${token}`);
  return fetch(apiUrl(path), { ...init, headers, credentials: "omit" });
}

/**
 * The origin people share and subscribe to (card links, calendar feeds):
 * this page's on the web, the deploy's in the app (whose own origin,
 * capacitor://localhost, means nothing to anyone else).
 */
export function publicOrigin(): string {
  if (isNative && API_BASE) return API_BASE;
  return typeof location !== "undefined" ? location.origin : "";
}

/**
 * A displayable URL for a stored picture: core's rule, with Telegram
 * file_ids resolved through this deploy's image route (absolute in the app).
 */
export function pictureUrl(value: unknown): string {
  return corePictureUrl(value, { imageRoute: apiUrl("/api/image") });
}
