// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/chat/status {ticket} — has the bot seen the code yet?
// `{pending: true}` until it has; then the session cookie is set (or, for
// the native app, a handoff sealed to its challenge is returned) exactly as
// an email link would, and the code is spent.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { chatSignInStatus, nativeMagicHandoff } from "@holons/auth-server";
import { authContext } from "$lib/server/auth/context";
import { chatLoginLimits, chatLoginReader } from "$lib/server/auth/chatLogin";
import { NATIVE_SCHEME } from "$lib/server/auth/native";
import {
  mintSession,
  sessionCookieOptions,
  SESSION_COOKIE,
} from "$lib/server/auth/session";

export const POST: RequestHandler = async ({ request, cookies, url }) => {
  let body: { ticket?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const ctx = authContext();
  const out = await chatSignInStatus(ctx, {
    ticket: body.ticket,
    reader: chatLoginReader(),
    limits: chatLoginLimits,
  });
  if (!out.ok) return json({ error: out.error }, { status: out.status });
  if (out.state === "pending")
    return json({ pending: true, expiresAt: out.expiresAt });

  const { token, expiresAt } = await mintSession(out.identity, ctx.session);
  if (out.nativeChallenge) {
    const sealed = await nativeMagicHandoff(
      { token, expiresAt },
      out.nativeChallenge,
      ctx.jwtSecret,
      NATIVE_SCHEME,
    );
    return json({ ok: true, native: true, ...sealed });
  }
  cookies.set(
    SESSION_COOKIE,
    token,
    sessionCookieOptions(url.protocol === "https:", expiresAt),
  );
  return json({ ok: true, returnTo: out.returnTo ?? "/" });
};
