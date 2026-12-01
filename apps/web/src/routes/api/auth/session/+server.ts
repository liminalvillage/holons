// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET    /api/auth/session — restore the signed-in identity from the session
//        cookie: a custodial sign-in (Telegram / email / OIDC) also receives
//        its derived signing key; a key-based one only its pubkey. Renews the
//        cookie (sliding idle window, capped by the policy's absolute age).
// DELETE /api/auth/session            — log out this session (denylisted).
// DELETE /api/auth/session?scope=all  — log out everywhere: every session of
//        this identity, on every device, stops working.
// Signer custody (org): GET returns the pubkey and the bunker pubkey, never a
// key; DELETE also revokes the session's NIP-46 client key in the signer
// (`?client=<hex>`), or every client of the subject with scope=all.
//
// In non-production builds, GET falls back to minting a session for the
// configured DEV_TELEGRAM_USER so local dev works without a real
// Telegram-registered domain. This is hard-gated to !import.meta.env.PROD.

import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { parseDevTelegramUser } from "@holons/core/auth";
import type { RequestHandler } from "./$types";
import {
  mintSession,
  readSession,
  revokeAllSessions,
  revokeSession,
  sessionCookieOptions,
  SESSION_COOKIE,
  type SessionIdentity,
  type TelegramProfile,
} from "$lib/server/auth/session";
import { authContext } from "$lib/server/auth/context";
import { buildSessionResponse, isNativeOrigin } from "@holons/auth-server";
import { revokeSessionClients } from "$lib/server/auth/signer";

function devProfile(): TelegramProfile | null {
  if (import.meta.env.PROD) return null;
  return parseDevTelegramUser(env.DEV_TELEGRAM_USER);
}

export const GET: RequestHandler = async ({ cookies, url, request }) => {
  const ctx = authContext();
  const secure = url.protocol === "https:";
  const session = await readSession(cookies.get(SESSION_COOKIE), ctx.session);

  let identity: SessionIdentity | null = session?.identity ?? null;
  if (!identity) {
    // Dev-only auto-login so the dashboard always has an identity locally.
    const dev = devProfile();
    if (dev) identity = { kind: "telegram", profile: dev };
  }
  if (!identity) {
    if (cookies.get(SESSION_COOKIE))
      cookies.delete(SESSION_COOKIE, { path: "/" });
    return json({ user: null }, { status: 401 });
  }

  let body;
  try {
    body = await buildSessionResponse(identity, {
      custody: ctx.custody,
      policy: ctx.policy,
      signer: ctx.signer,
      signerPubkey: ctx.signerPubkey,
    });
  } catch (err) {
    const reason = ctx.custodyError ?? (err as Error)?.message;
    console.error("Session restore failed:", reason);
    return json({ error: reason }, { status: 500 });
  }

  // Sliding renewal: the idle window restarts, auth_time is carried forward.
  // The superseded token is NOT denylisted (other tabs may have requests in
  // flight with it); it simply ages out, and logout-everywhere covers theft.
  const { token, expiresAt } = await mintSession(
    identity,
    ctx.session,
    session?.claims,
  );
  cookies.set(SESSION_COOKIE, token, sessionCookieOptions(secure, expiresAt));
  // A native app holds its session as a bearer token, not the cookie: hand
  // it the renewed one.
  if (isNativeOrigin(request.headers.get("origin")))
    return json({ ...body, session: { token, expiresAt } });
  return json(body);
};

export const DELETE: RequestHandler = async ({ cookies, url }) => {
  const ctx = authContext();
  const session = await readSession(cookies.get(SESSION_COOKIE), ctx.session);
  const everywhere = url.searchParams.get("scope") === "all";
  if (session) {
    // Signer clients and local sessions are independent: revoke both at once.
    await Promise.all([
      revokeSessionClients(ctx.signer, session.identity, {
        everywhere,
        clientPubkey: url.searchParams.get("client"),
      }),
      everywhere
        ? revokeAllSessions(session.identity, ctx.session)
        : revokeSession(session, ctx.session),
    ]);
  } else if (everywhere) {
    cookies.delete(SESSION_COOKIE, { path: "/" });
    return json({ error: "Not signed in" }, { status: 401 });
  }
  cookies.delete(SESSION_COOKIE, { path: "/" });
  return json({ ok: true, scope: everywhere ? "all" : "this" });
};
