// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// "Sign in with Holons" for other apps: the consent half (the round trip is
// in $lib/server/auth/apps.ts).
//
//   GET  /api/auth/app?app=…&redirectUri=…   which app asks, and where it returns
//   POST /api/auth/app {app, redirectUri, challenge, state, allow}
//        the signed-in person answered: where to send the browser, with a
//        sealed code (allow) or holons_error=denied (cancel)

import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import type { RequestHandler } from "./$types";
import { authContext } from "$lib/server/auth/context";
import { readSession, SESSION_COOKIE } from "$lib/server/auth/session";
import { createRateLimiter } from "$lib/server/auth/rateLimit";
import {
  appRedirect,
  appReturnUrl,
  isChallenge,
  isState,
  parseAppClients,
  sealAppCode,
} from "$lib/server/auth/apps";

const perSubject = createRateLimiter({ limit: 30, windowMs: 3_600_000 });
const NO_STORE = { "cache-control": "no-store" };
const UNKNOWN =
  "This app is not one this Holons server lets sign in (HOLONS_APP_CLIENTS), or it asked to return somewhere it may not.";

const clients = () => parseAppClients(env.HOLONS_APP_CLIENTS);

export const GET: RequestHandler = async ({ url }) => {
  const found = appRedirect(
    clients(),
    url.searchParams.get("app"),
    url.searchParams.get("redirectUri"),
  );
  if (!found) return json({ error: UNKNOWN }, { status: 400 });
  let returnHost = found.redirect;
  try {
    returnHost = new URL(found.redirect).host || found.redirect;
  } catch {
    /* an app scheme: shown as written */
  }
  return json(
    {
      appName: found.app.name,
      returnHost,
      signer: !!authContext().signer,
    },
    { headers: NO_STORE },
  );
};

export const POST: RequestHandler = async ({ cookies, request }) => {
  let body: {
    app?: unknown;
    redirectUri?: unknown;
    challenge?: unknown;
    state?: unknown;
    allow?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const found = appRedirect(clients(), body.app, body.redirectUri);
  if (!found) return json({ error: UNKNOWN }, { status: 400 });
  if (!isState(body.state) || !isChallenge(body.challenge))
    return json(
      { error: "This link is incomplete. Go back to the app and start again." },
      { status: 400 },
    );
  if (body.allow !== true) {
    return json(
      {
        redirect: appReturnUrl(found.redirect, {
          error: "denied",
          state: body.state,
        }),
      },
      { headers: NO_STORE },
    );
  }
  const ctx = authContext();
  if (!ctx.signer)
    return json(
      {
        error:
          "This server does not keep keys for its users, so it cannot sign for an app. Use your own signer app instead.",
      },
      { status: 404 },
    );
  const token = cookies.get(SESSION_COOKIE);
  const session = await readSession(token, ctx.session);
  if (!session || !token)
    return json({ error: "Not signed in" }, { status: 401 });
  if (!perSubject.hit(session.claims.sub ?? ""))
    return json({ error: "Too many requests" }, { status: 429 });
  const code = await sealAppCode(
    {
      token,
      app: found.app.id,
      redirect: found.redirect,
      challenge: body.challenge,
    },
    ctx.jwtSecret,
  );
  return json(
    { redirect: appReturnUrl(found.redirect, { code, state: body.state }) },
    { headers: NO_STORE },
  );
};
