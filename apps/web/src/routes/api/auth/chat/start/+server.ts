// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/chat/start {provider: whatsapp|signal, returnTo?, native?}
// → {code, ticket, url, number, text, expiresAt}. The page shows the code
// and a link to the deployment's bot; the person sends `login <code>` from
// their own account and the page polls /api/auth/chat/status with the
// ticket. See @holons/auth-server chat-login.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { isNativeChallenge, startChatSignIn } from "@holons/auth-server";
import { authContext } from "$lib/server/auth/context";
import { chatLoginLimits } from "$lib/server/auth/chatLogin";

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  let body: { provider?: unknown; returnTo?: unknown; native?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  if (body.native !== undefined && !isNativeChallenge(body.native as string)) {
    return json({ error: "Malformed app challenge." }, { status: 400 });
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
    nativeChallenge: body.native as string | undefined,
    // Codes cost nothing until a bot confirms one, but a caller is kept
    // from minting thousands: the same limit on every server.
    client,
    limits: chatLoginLimits,
  });
  if (!out.ok) return json({ error: out.error }, { status: out.status });
  const { ok: _ok, ...reply } = out;
  return json(reply);
};
