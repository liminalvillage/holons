// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/signer {clientPubkey} — signer custody (org edition): ask the
// tenant NIP-46 signer to authorize the client key this browser generated
// for its session. Answers `{ pubkey, bunker, expiresAt }`; the browser
// connects to `bunker` (kind 24133 over the tenant relay) and signs as the
// user without ever holding the user's key.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { authContext } from "$lib/server/auth/context";
import { readSession, SESSION_COOKIE } from "$lib/server/auth/session";
import { authorizeSessionClient } from "$lib/server/auth/signer";
import { createRateLimiter } from "$lib/server/auth/rateLimit";

// A browser authorizes one client per page load; 30 an hour per subject is generous.
const perSubject = createRateLimiter({ limit: 30, windowMs: 3_600_000 });

export const POST: RequestHandler = async ({ cookies, request }) => {
  const ctx = authContext();
  if (!ctx.signer) {
    return json(
      { error: "This server does not use a remote signer." },
      { status: 404 },
    );
  }
  const session = await readSession(cookies.get(SESSION_COOKIE), ctx.session);
  if (!session) return json({ error: "Not signed in" }, { status: 401 });
  if (!perSubject.hit(session.claims.sub ?? "")) {
    return json({ error: "Too many requests" }, { status: 429 });
  }
  let body: { clientPubkey?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  try {
    const res = await authorizeSessionClient(
      ctx.signer,
      session.identity,
      body.clientPubkey,
      { policy: ctx.session.policy, claims: session.claims },
    );
    return json(res, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    console.error("[auth] signer authorize failed:", msg);
    const clientError = /clientPubkey|own key|suspended|another subject/.test(
      msg,
    );
    return json(
      {
        error: clientError
          ? msg
          : "The signer could not authorize this device.",
      },
      { status: clientError ? 400 : 502 },
    );
  }
};
