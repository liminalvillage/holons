// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Redirect logins started by the native app (Capacitor, appId
// it.rigenerativa.holons). The rules — the sealed handoff bound to the app's
// challenge, CORS, the bearer token — are @holons/auth-server native.ts; this
// file only names the web's app scheme and wires the two halves a login
// route needs: remember the app's challenge at /login, send the session back
// into the app at /callback.

import type { Cookies } from "@sveltejs/kit";
import {
  NATIVE_LOGIN_COOKIE,
  isNativeChallenge,
  nativeCallbackUrl,
  nativeErrorUrl,
  sealNativeHandoff,
} from "@holons/auth-server";
import { transientCookieOptions } from "./session";

/** The app's URL scheme (= its Capacitor appId). Never from the request. */
export const NATIVE_SCHEME = "it.rigenerativa.holons";

/** At /login: remember `?native=<challenge>` (or forget a stale one). */
export function rememberNativeLogin(url: URL, cookies: Cookies): void {
  const challenge = url.searchParams.get("native");
  if (isNativeChallenge(challenge))
    cookies.set(
      NATIVE_LOGIN_COOKIE,
      challenge,
      transientCookieOptions(url.protocol === "https:"),
    );
  else cookies.delete(NATIVE_LOGIN_COOKIE, { path: "/" });
}

/** At /callback: the app's challenge, if the app started this login (read once). */
export function takeNativeLogin(cookies: Cookies): string | null {
  const challenge = cookies.get(NATIVE_LOGIN_COOKIE);
  cookies.delete(NATIVE_LOGIN_COOKIE, { path: "/" });
  return isNativeChallenge(challenge) ? challenge : null;
}

/** Where to send the browser so the app receives its session. */
export async function nativeReturnUrl(
  challenge: string,
  session: { token: string; expiresAt: number },
  jwtSecret: string,
): Promise<string> {
  return nativeCallbackUrl(
    NATIVE_SCHEME,
    await sealNativeHandoff(session, challenge, jwtSecret),
  );
}

/** Where to send the browser when the login failed or was cancelled. */
export function nativeFailureUrl(reason: string): string {
  return nativeErrorUrl(NATIVE_SCHEME, reason);
}
