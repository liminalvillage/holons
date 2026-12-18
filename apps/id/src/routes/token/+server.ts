// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /token — an app redeems its code (@holons/auth-server token.ts has the
// rules). Called by the app's own page or native shell, so it answers CORS
// for the apps' origins and for nothing else. No cookie is read here: the
// code carries the sign-in.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
  appCorsHeaders,
  exchangeAppCode,
  type TokenRequest,
} from "@holons/auth-server";
import { idContext } from "$lib/server/context";

export const OPTIONS: RequestHandler = ({ request }) => {
  const ctx = idContext();
  return new Response(null, {
    status: 204,
    headers: appCorsHeaders(ctx.origins, request.headers.get("origin")),
  });
};

export const POST: RequestHandler = async (event) => {
  const ctx = idContext();
  const origin = event.request.headers.get("origin");
  const cors = appCorsHeaders(ctx.origins, origin);
  const headers = { ...cors, "Cache-Control": "no-store" };
  // A browser page that is not one of the apps': refused before anything is read.
  if (
    origin &&
    origin !== event.url.origin &&
    !cors["Access-Control-Allow-Origin"]
  )
    return json({ error: "invalid_client" }, { status: 403, headers });
  if (!ctx.limits.tokenByIp.hit(event.getClientAddress()))
    return json({ error: "slow_down" }, { status: 429, headers });
  let body: TokenRequest;
  try {
    const text = await event.request.text();
    if (text.length > 16_384) throw new Error("too large");
    body = JSON.parse(text);
    if (!body || typeof body !== "object") throw new Error("not an object");
  } catch {
    return json({ error: "invalid_request" }, { status: 400, headers });
  }
  const res = await exchangeAppCode(body, {
    clients: ctx.clients,
    jwtSecret: ctx.auth.jwtSecret,
    session: ctx.auth.session,
    store: ctx.auth.session.store,
    signer: ctx.auth.signer,
  });
  return json(res.body, { status: res.status, headers });
};
