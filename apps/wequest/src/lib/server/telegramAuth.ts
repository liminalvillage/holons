// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server-side sign-in for wequest: Telegram identifies the person (writes are
// signed elsewhere; nobody receives a key here).
//
// The rules are shared with the web dashboard and the kiosk
// (@holons/auth-server): the Telegram OIDC round trip and the session token
// (lifetimes from the deployment's auth policy, revocation). This file is
// what is wequest's own: its session realm and cookie, shared across every
// hub subdomain, and the multi-tenant return trip through one canonical
// callback origin (TELEGRAM_OIDC_CALLBACK_ORIGIN).
//
//   /login    → redirect to Telegram (Authorization Code + PKCE)
//   /callback → exchange the code, verify the id_token, set the session cookie
//   /session  → the verified profile (or a dev user in non-prod)
//
// Lives under $lib/server, so SvelteKit never bundles it into the client.

import { env } from "$env/dynamic/private";
import type { Cookies } from "@sveltejs/kit";
import {
  buildAuthContext,
  mintSession,
  readSession,
  sessionCookieOptions,
  type AuthContext,
  type SessionRealm,
  type TelegramProfile,
} from "@holons/auth-server";
import type { EnvLike, SessionClaims } from "@holons/core/auth";

export { transientCookieOptions } from "@holons/auth-server";
export type { TelegramProfile };

export const SESSION_COOKIE = "wequest_session";

/** JWT issuer + audience: what makes a session wequest's and nobody else's. */
const SESSION_REALM: SessionRealm = {
  issuer: "holons-wequest",
  audience: "holons-wequest",
};

/**
 * Pure builder (tests pass their own env). wequest is the community edition
 * whatever HOLONS_EDITION says — in dev it shares one root `.env` with the
 * Business dashboard.
 */
export function buildWequestAuth(raw: EnvLike): AuthContext {
  return buildAuthContext(raw, { realm: SESSION_REALM, edition: "community" });
}

let cached: AuthContext | null = null;

/** wequest's auth context, built once per process. */
export function authContext(): AuthContext {
  cached ??= buildWequestAuth(env as EnvLike);
  return cached;
}

// --- Sessions ---

/** A live session's Telegram profile and claims, or null. */
export async function readTelegramSession(
  token: string | undefined | null,
  ctx: AuthContext = authContext(),
): Promise<{ profile: TelegramProfile; claims: SessionClaims } | null> {
  const session = await readSession(token, ctx.session);
  return session?.identity.kind === "telegram"
    ? { profile: session.identity.profile, claims: session.claims }
    : null;
}

/** The trusted Telegram profile of a session cookie, or null. */
export async function verifySession(
  token: string | undefined | null,
  ctx: AuthContext = authContext(),
): Promise<TelegramProfile | null> {
  return (await readTelegramSession(token, ctx))?.profile ?? null;
}

/**
 * Start (or renew) a session: mint the token and set the cookie, shared
 * across hub subdomains. Renewing passes the previous claims, so a deployment
 * with an absolute session lifetime keeps counting from the first sign-in.
 */
export async function setSessionCookie(
  cookies: Cookies,
  url: URL,
  profile: TelegramProfile,
  previous?: SessionClaims,
  ctx: AuthContext = authContext(),
): Promise<void> {
  const { token, expiresAt } = await mintSession(
    { kind: "telegram", profile },
    ctx.session,
    previous,
  );
  cookies.set(
    SESSION_COOKIE,
    token,
    sessionCookieOptions(url.protocol === "https:", expiresAt, {
      domain: cookieDomain(url.hostname),
    }),
  );
}

// --- Where a login returns to ---

/**
 * Whether `origin` is a safe place to redirect the user back to after login
 * (prevents the return cookie from being used as an open redirect): any
 * hubs.network host over https, or localhost in dev.
 */
export function isAllowedReturnOrigin(
  origin: string | undefined | null,
): boolean {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    const h = u.hostname;
    const isHub = h === "hubs.network" || h.endsWith(".hubs.network");
    const isLocal = h === "localhost" || h === "127.0.0.1";
    return (u.protocol === "https:" && isHub) || isLocal;
  } catch {
    return false;
  }
}

/**
 * Cookie domain for the request host: `.hubs.network` for any hub subdomain so
 * the session is shared across tenants; undefined for localhost/previews.
 */
export function cookieDomain(hostname: string): string | undefined {
  return hostname === "hubs.network" || hostname.endsWith(".hubs.network")
    ? ".hubs.network"
    : undefined;
}
