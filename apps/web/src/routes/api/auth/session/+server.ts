// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET    /api/auth/session — who the session cookie says is signed in. Every
//        session here is a key's: the browser holds the key (Holons ID hands
//        it over, or a passkey or the person's own key), and `/api/auth/key`
//        started the session with a proof. Renews the cookie (sliding idle
//        window, capped by the policy's absolute age).
// DELETE /api/auth/session            — log out this session (denylisted).
// DELETE /api/auth/session?scope=all  — log out everywhere: every session of
//        this identity, on every device, stops working.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
  mintSession,
  readSession,
  revokeAllSessions,
  revokeSession,
  sessionCookieOptions,
  SESSION_COOKIE,
} from "$lib/server/auth/session";
import { authContext } from "$lib/server/auth/context";
import { isNativeOrigin } from "@holons/auth-server";

export const GET: RequestHandler = async ({ cookies, url, request }) => {
  const ctx = authContext();
  const session = await readSession(cookies.get(SESSION_COOKIE), ctx.session);
  // A session from before key-only sign-in (Telegram, email, OIDC, the
  // tenant signer) carries no key this browser holds: it signs in again.
  const identity = session?.identity.kind === "key" ? session.identity : null;
  if (!session || !identity) {
    if (cookies.get(SESSION_COOKIE))
      cookies.delete(SESSION_COOKIE, { path: "/" });
    return json({ user: null }, { status: 401 });
  }

  // Sliding renewal: the idle window restarts, auth_time is carried forward.
  // The superseded token is NOT denylisted (other tabs may have requests in
  // flight with it); it simply ages out, and logout-everywhere covers theft.
  const { token, expiresAt } = await mintSession(
    identity,
    ctx.session,
    session.claims,
  );
  cookies.set(
    SESSION_COOKIE,
    token,
    sessionCookieOptions(url.protocol === "https:", expiresAt),
  );
  const body = {
    user: null,
    identity: { provider: identity.provider, pubkey: identity.pubkey },
    policy: {
      allowKeyExport: ctx.policy.allowKeyExport,
      custodialOnly: ctx.policy.custodialOnly,
    },
  };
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
    await (everywhere
      ? revokeAllSessions(session.identity, ctx.session)
      : revokeSession(session, ctx.session));
  } else if (everywhere) {
    cookies.delete(SESSION_COOKIE, { path: "/" });
    return json({ error: "Not signed in" }, { status: 401 });
  }
  cookies.delete(SESSION_COOKIE, { path: "/" });
  return json({ ok: true, scope: everywhere ? "all" : "this" });
};
