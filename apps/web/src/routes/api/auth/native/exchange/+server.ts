// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/native/exchange — the native app redeems the sealed handoff
// a redirect login sent to its URL scheme, with the verifier only it holds,
// for its session token (held as a bearer token; see @holons/auth-server
// native.ts for the whole round trip).

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { openNativeHandoff } from "@holons/auth-server";
import { readSession } from "$lib/server/auth/session";
import { authContext } from "$lib/server/auth/context";

export const POST: RequestHandler = async ({ request }) => {
  let body: { handoff?: unknown; verifier?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const ctx = authContext();
  const session = await openNativeHandoff(
    String(body.handoff ?? ""),
    String(body.verifier ?? ""),
    ctx.jwtSecret,
  );
  // Still live (not revoked between the callback and now)?
  if (!session || !(await readSession(session.token, ctx.session)))
    return json({ error: "Invalid or expired handoff" }, { status: 401 });
  return json({ session });
};
