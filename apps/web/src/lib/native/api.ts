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
import {
  mediaGrantLive,
  signMediaUrl,
  type MediaGrant,
} from "@holons/core/auth";

/** Running inside the iOS/Android app. */
export const isNative = Capacitor.isNativePlatform();

/** Where /api/* lives: "" (same origin) on the web, the deploy natively. */
export const API_BASE = String(import.meta.env.VITE_API_BASE ?? "").replace(
  /\/+$/,
  "",
);

/**
 * Absolute (native) or same-origin (web) URL of a server route. In the app a
 * media route (/api/image, /api/avatar) comes back signed, so an <img> can
 * load it without the bearer it cannot send (see "media grant" below).
 */
export function apiUrl(path: string): string {
  const url = path.startsWith("/") ? API_BASE + path : path;
  return isNative ? signMediaUrl(url, grant) : url;
}

/** A member's profile picture (Telegram id), through this deploy's route. */
export function avatarUrl(userId: unknown): string {
  return apiUrl(
    `/api/avatar?user_id=${encodeURIComponent(String(userId ?? ""))}`,
  );
}

// --- The native session (bearer token) ---

const TOKEN_KEY = "holons_session";
let token: string | null = null;
let loaded: Promise<void> | null = null;

// --- The media grant (native only) ---
//
// The Business edition keeps /api/image and /api/avatar behind a session; an
// <img> cannot send the bearer, so the app signs those URLs with a short-lived
// grant from GET /api/auth/media-grant: bound to this session's subject,
// scoped to the media routes, never the session token itself (rules:
// @holons/core/auth media-url.ts).

const GRANT_KEY = "holons_media_grant";
/** Fetch a new grant once the held one has less than this left, seconds. */
const GRANT_REFRESH_S = 30 * 60;
let grant: MediaGrant | null = null;
let grantTimer: ReturnType<typeof setInterval> | null = null;

const nowS = () => Math.floor(Date.now() / 1000);

/** Get a fresh media grant for the current session (no-op without one). */
export async function refreshMediaGrant(): Promise<void> {
  if (!isNative || !token) return;
  try {
    const res = await fetch(apiUrl("/api/auth/media-grant"), {
      headers: { Authorization: `Bearer ${token}` },
      credentials: "omit",
    });
    if (!res.ok) return;
    const body = await res.json();
    if (!mediaGrantLive(body?.grant)) return;
    grant = body.grant;
    await Preferences.set({ key: GRANT_KEY, value: JSON.stringify(grant) });
  } catch {
    /* offline: pictures wait for the next refresh */
  }
}

function keepMediaGrantFresh(): void {
  if (!grant || grant.exp - nowS() < GRANT_REFRESH_S) void refreshMediaGrant();
  grantTimer ??= setInterval(() => {
    if (token && (!grant || grant.exp - nowS() < GRANT_REFRESH_S))
      void refreshMediaGrant();
  }, 5 * 60_000);
}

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
    try {
      const raw = (await Preferences.get({ key: GRANT_KEY })).value;
      const held = raw ? JSON.parse(raw) : null;
      grant = token && mediaGrantLive(held) ? held : null;
    } catch {
      grant = null;
    }
    // First pictures render signed: wait for a grant when none is held.
    if (token && !grant) await refreshMediaGrant();
    if (token) keepMediaGrantFresh();
  })());
}

/** Keep (or, with null, drop) the native session token. */
export async function setNativeSession(
  session: { token: string; expiresAt: number } | null,
): Promise<void> {
  if (!isNative) return;
  await load();
  token = session?.token ?? null;
  grant = null;
  try {
    if (session)
      await Preferences.set({ key: TOKEN_KEY, value: JSON.stringify(session) });
    else await Preferences.remove({ key: TOKEN_KEY });
    await Preferences.remove({ key: GRANT_KEY });
  } catch {
    /* storage unavailable: the token lives for this run only */
  }
  if (token) {
    await refreshMediaGrant();
    keepMediaGrantFresh();
  }
}

/**
 * Wait until the stored session (and its media grant) is loaded, so the
 * first pictures render signed. Resolves at once on the web.
 */
export function nativeSessionReady(): Promise<void> {
  return load();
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
  const url = corePictureUrl(value, { imageRoute: API_BASE + "/api/image" });
  return isNative ? signMediaUrl(url, grant) : url;
}
