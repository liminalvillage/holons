// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/email/verify {token} — redeem a magic link: check signature
// and expiry, burn its nonce (single use), and set the session cookie for
// `email:<address>`. The client then restores via /api/auth/session, which
// hands it the custodial signing key — exactly like Telegram.
//
// A link the native app asked for (its token carries the app's challenge)
// never sets a cookie: the reply is a handoff sealed to that challenge,
// `{ handoff, open }`. The app redeems `handoff` with its verifier
// (/api/auth/native/exchange); a browser the link opened in sends the
// person on to the app with `open` (the app-scheme deep link).

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
  isEmailAllowed,
  isMethodAllowed,
  verifyMagicLinkToken,
} from "@holons/core/auth";
import { nativeMagicHandoff } from "@holons/auth-server";
import { authContext, custodyReady } from "$lib/server/auth/context";
import { NATIVE_SCHEME } from "$lib/server/auth/native";
import {
  mintSession,
  sessionCookieOptions,
  SESSION_COOKIE,
} from "$lib/server/auth/session";

const MESSAGES: Record<string, string> = {
  expired: "This sign-in link has expired. Request a new one.",
  used: "This sign-in link was already used. Request a new one.",
};

export const POST: RequestHandler = async ({ request, cookies, url }) => {
  const ctx = authContext();
  if (
    !isMethodAllowed(ctx.policy, "email") ||
    !custodyReady(ctx) ||
    !ctx.jwtSecret
  ) {
    return json(
      { error: "Email sign-in is not available on this server." },
      { status: 404 },
    );
  }
  let body: { token?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }

  const verdict = verifyMagicLinkToken(body.token, { secret: ctx.jwtSecret });
  if (!verdict.ok) {
    return json(
      {
        error:
          MESSAGES[verdict.reason] ??
          "This sign-in link is not valid. Request a new one.",
      },
      { status: 401 },
    );
  }
  const { email, nonce, exp, rt, chal } = verdict.payload;
  // Policy may have tightened since the link was sent.
  if (!isEmailAllowed(ctx.policy, email)) {
    return json(
      { error: "This organization only accepts its own email addresses." },
      { status: 403 },
    );
  }
  if (!(await ctx.session.store.consume(`magic:${nonce}`, exp))) {
    return json({ error: MESSAGES.used }, { status: 401 });
  }

  const { token, expiresAt } = await mintSession(
    {
      kind: "custodial",
      provider: "email",
      subject: email,
      profile: { email },
    },
    ctx.session,
  );
  if (chal) {
    const sealed = await nativeMagicHandoff(
      { token, expiresAt },
      chal,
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
  return json({ ok: true, returnTo: rt ?? "/" });
};
