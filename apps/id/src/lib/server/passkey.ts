// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The two passkey calls (@holons/auth-server passkey.ts has the rules),
// answered to the apps themselves: CORS for their origins and nothing else,
// no cookie read, a small body, a limit per caller.

import { json, type RequestEvent } from "@sveltejs/kit";
import { appCorsHeaders, type PasskeyResponse } from "@holons/auth-server";
import { idContext, type IdContext } from "./context";

export function passkeyPreflight({ request }: RequestEvent): Response {
  const ctx = idContext();
  return new Response(null, {
    status: 204,
    headers: appCorsHeaders(ctx.origins, request.headers.get("origin")),
  });
}

/** Read the call, run it, answer; `run` gets the body and this call's own URL. */
export async function passkeyCall(
  event: RequestEvent,
  run: (
    body: Record<string, unknown>,
    ctx: IdContext,
    url: string,
  ) => Promise<PasskeyResponse>,
): Promise<Response> {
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
  if (!ctx.limits.passkeyByIp.hit(event.getClientAddress()))
    return json({ error: "slow_down" }, { status: 429, headers });
  let body: Record<string, unknown>;
  try {
    const text = await event.request.text();
    if (text.length > 16_384) throw new Error("too large");
    body = JSON.parse(text);
    if (!body || typeof body !== "object") throw new Error("not an object");
  } catch {
    return json({ error: "invalid_request" }, { status: 400, headers });
  }
  const res = await run(body, ctx, `${event.url.origin}${event.url.pathname}`);
  return json(res.body, { status: res.status, headers });
}
