// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/app/token — an app redeems the code the person's consent
// sent to its redirect URI, with the verifier only it holds, and names the
// client key it made: the tenant signer authorizes that key for the person,
// and the answer is where to reach the signer (a bunker URL, its secret
// single-use). Called cross-origin from the apps' own pages: CORS answers
// their origins (HOLONS_APP_CLIENTS) only, without credentials.

import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import type { RequestHandler } from "./$types";
import { authContext } from "$lib/server/auth/context";
import { readSession } from "$lib/server/auth/session";
import { authorizeSessionClient } from "$lib/server/auth/signer";
import {
  appCorsHeaders,
  appOrigins,
  appRedirect,
  openAppCode,
  parseAppClients,
} from "$lib/server/auth/apps";

const corsFor = (request: Request) => {
  const clients = parseAppClients(env.HOLONS_APP_CLIENTS);
  return {
    clients,
    cors: appCorsHeaders(appOrigins(clients), request.headers.get("origin")),
  };
};

export const OPTIONS: RequestHandler = async ({ request }) => {
  const { cors } = corsFor(request);
  return new Response(null, {
    status: cors["Access-Control-Allow-Origin"] ? 204 : 403,
    headers: cors,
  });
};

export const POST: RequestHandler = async ({ request }) => {
  const { clients, cors } = corsFor(request);
  const headers = { ...cors, "cache-control": "no-store" };
  const fail = (error: string, status: number) =>
    json({ error }, { status, headers });
  let body: {
    app?: unknown;
    redirectUri?: unknown;
    code?: unknown;
    verifier?: unknown;
    clientPubkey?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return fail("Expected a JSON body", 400);
  }
  const found = appRedirect(clients, body.app, body.redirectUri);
  if (!found) return fail("Unknown app or redirect", 400);
  const ctx = authContext();
  if (!ctx.signer)
    return fail("This server keeps no signer for its users", 404);
  const token = await openAppCode(
    body.code,
    { app: found.app.id, redirect: found.redirect, verifier: body.verifier },
    ctx.jwtSecret,
  );
  // Still live (not signed out or revoked between Allow and now)?
  const session = token ? await readSession(token, ctx.session) : null;
  if (!session) return fail("Invalid or expired code", 401);
  try {
    const res = await authorizeSessionClient(
      ctx.signer,
      session.identity,
      body.clientPubkey,
      {
        policy: ctx.session.policy,
        claims: session.claims,
      },
    );
    return json(
      { bunker: res.bunker, expiresAt: res.expiresAt ?? null },
      { headers },
    );
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    console.error(`[auth] app ${found.app.id}: signer authorize failed:`, msg);
    const clientError = /clientPubkey|own key|suspended|another subject/.test(
      msg,
    );
    return fail(
      clientError ? msg : "The signer could not authorize this app.",
      clientError ? 400 : 502,
    );
  }
};
