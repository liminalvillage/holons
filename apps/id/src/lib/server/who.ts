// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Who is at this browser: the session cookie, and how to name its holder.

import { createHash } from "node:crypto";
import type { Cookies } from "@sveltejs/kit";
import {
  appOffers,
  issuerName,
  mintSession,
  readSession,
  revokeSession,
  sessionCookieOptions,
  type AppClient,
  type SessionIdentity,
  type VerifiedSession,
} from "@holons/auth-server";
import { isMethodAllowed, sessionAuthTime } from "@holons/core/auth";
import { SESSION_COOKIE, type IdContext } from "./context";
import { CHAT_APPS, CHAT_NAMES, chatOffered, isChatApp } from "./chat";

export async function currentSession(
  cookies: Cookies,
  ctx: IdContext,
): Promise<(VerifiedSession & { token: string }) | null> {
  const token = cookies.get(SESSION_COOKIE);
  const session = await readSession(token, ctx.auth.session);
  return session && token ? { ...session, token } : null;
}

/**
 * Sign this browser in as `identity`. `trip` (`tripOf`) is the app's trip
 * the sign-in was made for, if any: it alone goes on without "Continue as…".
 */
export async function signIn(
  cookies: Cookies,
  url: URL,
  ctx: IdContext,
  identity: SessionIdentity,
  trip: string | null = null,
): Promise<string> {
  const { token, expiresAt } = await mintSession(identity, ctx.auth.session);
  const secure = url.protocol === "https:";
  cookies.set(SESSION_COOKIE, token, sessionCookieOptions(secure, expiresAt));
  if (trip)
    cookies.set(FRESH_COOKIE, trip, {
      path: "/",
      httpOnly: true,
      secure,
      sameSite: "lax",
      maxAge: 120,
    });
  else cookies.delete(FRESH_COOKIE, { path: "/" });
  return token;
}

export async function signOut(cookies: Cookies, ctx: IdContext): Promise<void> {
  const session = await currentSession(cookies, ctx);
  if (session) await revokeSession(session, ctx.auth.session);
  cookies.delete(SESSION_COOKIE, { path: "/" });
  cookies.delete(FRESH_COOKIE, { path: "/" });
}

/**
 * Set by a sign-in made for an app's trip, read once by the page it returns
 * to: "this person signed in a moment ago, for THIS trip" — so one of our
 * own apps is not asked "Continue as…?" right after they typed their code.
 * It names the trip (a digest of its PKCE challenge), so a link to another
 * trip opened in the same two minutes still has to be agreed to; and it is
 * httpOnly, so a page cannot fake it.
 */
const FRESH_COOKIE = "id_fresh";

/** The trip an /authorize address is for, or null when it is for none. */
export function tripOf(query: URLSearchParams): string | null {
  const challenge = query.get("code_challenge");
  return challenge
    ? createHash("sha256").update(challenge).digest("base64url").slice(0, 22)
    : null;
}

export function takeFresh(cookies: Cookies, trip: string | null): boolean {
  const kept = cookies.get(FRESH_COOKIE);
  if (kept) cookies.delete(FRESH_COOKIE, { path: "/" });
  return !!trip && kept === trip;
}

/** Sensitive changes (key out, sign-ins added or removed) need a sign-in this recent. */
export const RECENT_S = 15 * 60;

export function isRecent(
  session: VerifiedSession,
  now = Math.floor(Date.now() / 1000),
): boolean {
  return now - sessionAuthTime(session.claims, now) <= RECENT_S;
}

export interface Who {
  /** The address or the provider's name: how this sign-in is told apart. */
  label: string;
  name?: string;
  picture?: string;
}

export function whoOf(identity: SessionIdentity, ctx: IdContext): Who {
  if (identity.kind === "telegram") {
    const p = identity.profile;
    return {
      label: p.username ? `@${p.username}` : "Telegram",
      name: [p.first_name, p.last_name].filter(Boolean).join(" ") || undefined,
      picture: p.photo_url,
    };
  }
  if (identity.kind === "custodial") {
    if (identity.provider === "email")
      return { label: identity.subject, name: identity.profile.name };
    // A chat account is named by its app: its id is phone-number-grade.
    if (isChatApp(identity.provider))
      return { label: CHAT_NAMES[identity.provider] };
    const provider =
      ctx.auth.oidcProviders.find((p) => p.id === identity.providerId)?.label ??
      issuerName(identity.subject.slice(0, identity.subject.lastIndexOf("|")));
    return {
      label: identity.vouchedEmail ?? identity.profile.email ?? provider,
      name: identity.profile.name,
      picture: identity.profile.picture,
    };
  }
  return { label: "" };
}

export interface Methods {
  email: boolean;
  telegram: boolean;
  providers: { id: string; label: string }[];
  /** Chat apps (./chat.ts): WhatsApp, Signal. */
  chats: { id: string; label: string }[];
}

/** The sign-in methods this server can finish, narrowed to what an app shows. */
export function methodsFor(
  ctx: IdContext,
  app?: Pick<AppClient, "methods">,
): Methods {
  const a = ctx.auth;
  const up = !!a.jwtSecret && !!a.signer;
  const shows = (m: string) => !app || appOffers(app, m);
  return {
    email:
      up && !!a.email && isMethodAllowed(a.policy, "email") && shows("email"),
    telegram:
      up &&
      !!a.telegram.clientId &&
      !!a.telegram.clientSecret &&
      isMethodAllowed(a.policy, "telegram") &&
      shows("telegram"),
    providers:
      up && isMethodAllowed(a.policy, "oidc")
        ? a.oidcProviders
            .filter((p) => shows(p.id))
            .map((p) => ({ id: p.id, label: p.label }))
        : [],
    chats: up
      ? CHAT_APPS.filter((c) => chatOffered(ctx, c) && shows(c)).map((c) => ({
          id: c,
          label: CHAT_NAMES[c],
        }))
      : [],
  };
}
