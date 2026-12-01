// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/email/start {email, returnTo?, native?} — email a single-use sign-in
// link. The link carries its token in the URL FRAGMENT (`/#magic=…`), so it
// never reaches server logs or Referer headers, and the app asks for one
// click before redeeming it — mail scanners that prefetch links cannot burn
// it. The reply is the same whether or not the address has an account.
//
// From the native app, `native` is its challenge (native/login.ts): the
// link then points at /auth/app — a path the app claims as a universal /
// App Link — and redeeming it yields a handoff sealed to that challenge
// instead of a browser session (verify/+server.ts).

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
  createMagicLinkToken,
  isEmailAllowed,
  isMethodAllowed,
  magicLinkEmail,
  magicLinkUrl,
  normalizeEmail,
  MAGIC_LINK_TTL_S,
} from "@holons/core/auth";
import { isNativeChallenge } from "@holons/auth-server";
import { authContext, custodyReady } from "$lib/server/auth/context";
import { createRateLimiter } from "$lib/server/auth/rateLimit";

// One link per address per minute, 5 per hour; 20 sends per hour per client IP.
const perEmailBurst = createRateLimiter({ limit: 1, windowMs: 60_000 });
const perEmailHour = createRateLimiter({ limit: 5, windowMs: 3_600_000 });
const perClient = createRateLimiter({ limit: 20, windowMs: 3_600_000 });

export const POST: RequestHandler = async ({
  request,
  url,
  getClientAddress,
}) => {
  const ctx = authContext();
  if (
    !isMethodAllowed(ctx.policy, "email") ||
    !ctx.email ||
    !custodyReady(ctx) ||
    !ctx.jwtSecret
  ) {
    return json(
      { error: "Email sign-in is not available on this server." },
      { status: 404 },
    );
  }

  let body: { email?: unknown; returnTo?: unknown; native?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const email = normalizeEmail(body.email);
  if (!email) {
    return json(
      { error: "That doesn't look like an email address." },
      { status: 400 },
    );
  }
  if (!isEmailAllowed(ctx.policy, email)) {
    return json(
      { error: "This organization only accepts its own email addresses." },
      { status: 403 },
    );
  }

  let client = "unknown";
  try {
    client = getClientAddress();
  } catch {
    /* adapter without client address */
  }
  if (
    !perClient.hit(client) ||
    !perEmailBurst.hit(email) ||
    !perEmailHour.hit(email)
  ) {
    return json(
      { error: "Too many sign-in emails — wait a minute and try again." },
      { status: 429 },
    );
  }

  if (body.native !== undefined && !isNativeChallenge(body.native as string)) {
    return json({ error: "Malformed app challenge." }, { status: 400 });
  }
  const nativeChallenge = body.native as string | undefined;
  const token = createMagicLinkToken({
    email,
    secret: ctx.jwtSecret,
    returnTo: typeof body.returnTo === "string" ? body.returnTo : undefined,
    nativeChallenge,
  });
  const link = magicLinkUrl(url.origin, token, !!nativeChallenge);
  try {
    await ctx.email.send({
      to: email,
      ...magicLinkEmail({ link, ttlS: MAGIC_LINK_TTL_S }),
    });
  } catch (err) {
    console.error("Magic-link email failed:", (err as Error)?.message);
    return json(
      { error: "Could not send the email. Try again shortly." },
      { status: 502 },
    );
  }
  return json({ ok: true });
};
