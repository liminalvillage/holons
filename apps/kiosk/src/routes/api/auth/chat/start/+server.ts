// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/chat/start {provider: whatsapp|signal, returnTo?}
// → {code, ticket, url, number, text, expiresAt}: the code to send the
// deployment's bot, and the ticket this browser polls /api/auth/chat/status
// with. See @holons/auth-server chat-login.

import { json } from "@sveltejs/kit";
import { startChatSignIn } from "@holons/auth-server";
import type { RequestHandler } from "./$types";
import { chatLoginLimits } from "$lib/server/chatLogin";
import { authContext } from "$lib/server/telegramAuth";

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  let body: { provider?: unknown; returnTo?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  let client = "unknown";
  try {
    client = getClientAddress();
  } catch {
    /* adapter without client address */
  }
  const out = await startChatSignIn(authContext(), {
    provider: body.provider,
    returnTo: body.returnTo,
    client,
    limits: chatLoginLimits,
  });
  if (!out.ok) return json({ error: out.error }, { status: out.status });
  const { ok: _ok, ...reply } = out;
  return json(reply);
};
