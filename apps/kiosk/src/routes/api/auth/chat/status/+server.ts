// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/chat/status {ticket} — `{pending: true}` until the bot has
// seen `login <code>` from the person's account; then the session cookie is
// set (the app gets its bearer session in the body) and the code is spent.
// The client then restores through /api/auth/session as after any login.

import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { chatSignInStatus, isNativeOrigin } from "@holons/auth-server";
import type { HoloSphere } from "holosphere";
import type { RequestHandler } from "./$types";
import { deployedHolosphere } from "$lib/server/front";
import {
  authContext,
  setSessionCookie,
  type KioskIdentity,
} from "$lib/server/telegramAuth";

let reader: HoloSphere | null = null;

export const POST: RequestHandler = async ({ request, cookies, url }) => {
  let body: { ticket?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  reader ??= deployedHolosphere(env);
  const hs = reader;
  const out = await chatSignInStatus(authContext(), {
    ticket: body.ticket,
    reader: { get: (holon, lens, key) => hs.get(holon, lens, key) },
  });
  if (!out.ok) return json({ error: out.error }, { status: out.status });
  if (out.state === "pending")
    return json({ pending: true, expiresAt: out.expiresAt });
  // A chat sign-in is a Telegram person or a chat account: both kiosk identities.
  const session = await setSessionCookie(
    cookies,
    url,
    out.identity as KioskIdentity,
  );
  return json({
    ok: true,
    returnTo: out.returnTo ?? "/",
    ...(isNativeOrigin(request.headers.get("origin")) ? { session } : {}),
  });
};
