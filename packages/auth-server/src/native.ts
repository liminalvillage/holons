// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Sign-in for the native apps (Capacitor builds of the kiosk and the web).
//
// A native app is served from the device (capacitor://localhost on iOS,
// https://localhost on Android), not from the deploy, so:
//
//   - its calls to /api/* are cross-origin: the routes answer CORS for those
//     two origins only, and the session rides in `Authorization: Bearer`
//     instead of the httpOnly cookie (a webview drops third-party cookies);
//   - a redirect login (Telegram, OIDC) runs in the system browser, whose
//     cookie jar the app cannot read. The callback hands the session back
//     through the app's own URL scheme — sealed, and bound to a PKCE-style
//     challenge the app made, so whoever else catches the deep link holds
//     a ciphertext they cannot redeem:
//
//       app:     verifier = random, challenge = b64url(sha256(verifier))
//       browser: /api/auth/<provider>/login?native=<challenge>
//       server:  callback → <scheme>://auth/callback?handoff=<sealed>
//       app:     POST /api/auth/native/exchange {handoff, verifier} → token
//
// The handoff is stateless (a serverless deploy keeps no store): it lives two
// minutes, which bounds a replay to the holder of the verifier.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CompactEncrypt, compactDecrypt } from "jose";

/** Where the native apps are served from (Capacitor's defaults). */
export const NATIVE_ORIGINS: readonly string[] = [
  "capacitor://localhost",
  "https://localhost",
];

/** Whether an `Origin` header is one of the native apps. */
export function isNativeOrigin(origin: string | null | undefined): boolean {
  return !!origin && NATIVE_ORIGINS.includes(origin);
}

/**
 * CORS headers for a native app's request, or none for any other origin
 * (browsers then keep the routes same-origin, as before). No credentials:
 * the native apps send the session as a bearer token.
 */
export function nativeCorsHeaders(
  origin: string | null | undefined,
): Record<string, string> {
  if (!isNativeOrigin(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin as string,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, X-Requested-With",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

/** The bearer token of a request's `Authorization` header, if any. */
export function bearerToken(header: string | null | undefined): string | null {
  const m = /^Bearer\s+([A-Za-z0-9._~+/=-]{16,4096})\s*$/.exec(header ?? "");
  return m ? m[1] : null;
}

/** A challenge is b64url(sha256(verifier)): 43 url-safe characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** A verifier: 43–128 url-safe characters (RFC 7636 §4.1). */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export function isNativeChallenge(v: string | null | undefined): v is string {
  return !!v && CHALLENGE.test(v);
}

/** b64url(sha256(verifier)) — what the app sends to start a login. */
export function nativeChallengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** A fresh verifier (the app makes its own; this one is for tests/tools). */
export function newNativeVerifier(): string {
  return randomBytes(32).toString("base64url");
}

/** Lifetime of a handoff, seconds. */
export const HANDOFF_TTL_S = 120;

const keyOf = (jwtSecret: string) =>
  new Uint8Array(
    createHash("sha256")
      .update(`holons-native-handoff:${jwtSecret}`)
      .digest(),
  );

interface HandoffPayload {
  tok: string;
  exp: number;
  chal: string;
  hexp: number;
}

/**
 * Seal a freshly minted session for the trip back to the app: encrypted
 * (A256GCM, key derived from the deploy's AUTH_JWT_SECRET) so the deep link
 * reveals nothing, and bound to the app's challenge.
 */
export async function sealNativeHandoff(
  session: { token: string; expiresAt: number },
  challenge: string,
  jwtSecret: string,
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  if (!jwtSecret) throw new Error("AUTH_JWT_SECRET is not configured");
  if (!isNativeChallenge(challenge))
    throw new Error("native handoff: malformed challenge");
  const payload: HandoffPayload = {
    tok: session.token,
    exp: session.expiresAt,
    chal: challenge,
    hexp: now + HANDOFF_TTL_S,
  };
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", cty: "holons-handoff" })
    .encrypt(keyOf(jwtSecret));
}

/**
 * Redeem a handoff with the verifier only the app holds. Returns the session
 * token and its expiry, or null (tampered, expired, wrong verifier).
 */
export async function openNativeHandoff(
  handoff: string,
  verifier: string,
  jwtSecret: string,
  now = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAt: number } | null> {
  if (!jwtSecret || !handoff || handoff.length > 8192) return null;
  if (!VERIFIER.test(verifier ?? "")) return null;
  let p: HandoffPayload;
  try {
    const { plaintext } = await compactDecrypt(handoff, keyOf(jwtSecret));
    p = JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    return null;
  }
  if (typeof p?.tok !== "string" || typeof p.chal !== "string") return null;
  if (!(p.hexp >= now)) return null;
  const want = Buffer.from(p.chal);
  const got = Buffer.from(nativeChallengeOf(verifier));
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { token: p.tok, expiresAt: p.exp };
}

/**
 * The deep link that carries a handoff back into the app. The scheme is the
 * deploy's own constant (never taken from the request), so the callback can
 * never be turned into an open redirect.
 */
export function nativeCallbackUrl(scheme: string, handoff: string): string {
  if (!/^[a-z][a-z0-9+.-]*$/.test(scheme))
    throw new Error("native callback: malformed scheme");
  return `${scheme}://auth/callback?handoff=${encodeURIComponent(handoff)}`;
}

/** The deep link for a failed login, so the app can say why. */
export function nativeErrorUrl(scheme: string, reason: string): string {
  if (!/^[a-z][a-z0-9+.-]*$/.test(scheme))
    throw new Error("native callback: malformed scheme");
  return `${scheme}://auth/callback?error=${encodeURIComponent(reason.slice(0, 200))}`;
}

/**
 * An emailed sign-in link the app asked for (its token carries the app's
 * challenge, core magic-link `chal`). Whoever redeems it — the app itself
 * after a universal link, or a browser the link opened in — gets the session
 * only sealed to that challenge, never as a cookie or in the clear: the app
 * exchanges `handoff` with its verifier (POST /api/auth/native/exchange); a
 * browser page sends the person on with `open`, the app-scheme deep link.
 */
export async function nativeMagicHandoff(
  session: { token: string; expiresAt: number },
  challenge: string,
  jwtSecret: string,
  scheme: string,
  now?: number,
): Promise<{ handoff: string; open: string }> {
  const handoff = await sealNativeHandoff(session, challenge, jwtSecret, now);
  return { handoff, open: nativeCallbackUrl(scheme, handoff) };
}

/** The cookie a login uses to remember that a native app started it. */
export const NATIVE_LOGIN_COOKIE = "native_login";
