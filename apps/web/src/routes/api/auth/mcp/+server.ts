// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// "Sign in with Holons" for the remote MCP server (packages/mcp-ui, OAuth on).
// The MCP server generated a client key for one pending OAuth sign-in and
// sent the browser to /mcp/connect with only the URL to come back to.
//
//   GET  /api/auth/mcp?returnTo=…  who is asking, as the MCP server reports it
//   POST /api/auth/mcp {returnTo}  the signed-in person consented: ask the
//                                  tenant signer to authorize that key for
//                                  them, and answer where to send the browser
//
// `returnTo` must be on HOLONS_MCP_PUBLIC_URL. The client's name, return host
// and key are fetched from that server, never read from the link, so a forged
// link cannot dress an attacker's sign-in up as someone else's. The bunker
// URL's secret is single-use and only works with the key the MCP server holds.

import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import type { RequestHandler } from "./$types";
import { authContext } from "$lib/server/auth/context";
import { readSession, SESSION_COOKIE } from "$lib/server/auth/session";
import { authorizeSessionClient } from "$lib/server/auth/signer";
import { createRateLimiter } from "$lib/server/auth/rateLimit";
import { fetchMcpPending, mcpReturnUrl } from "$lib/server/auth/mcp";

const perSubject = createRateLimiter({ limit: 20, windowMs: 3_600_000 });
const NO_STORE = { "cache-control": "no-store" };
const UNTRUSTED =
  "This MCP server is not the one this Holons server trusts (HOLONS_MCP_PUBLIC_URL).";
const EXPIRED =
  "This sign-in has expired or was already used. Go back to your app and connect again.";

export const GET: RequestHandler = async ({ url }) => {
  const back = mcpReturnUrl(
    url.searchParams.get("returnTo"),
    env.HOLONS_MCP_PUBLIC_URL,
  );
  if (!back) return json({ error: UNTRUSTED }, { status: 400 });
  const info = await fetchMcpPending(back);
  if (!info) return json({ error: EXPIRED }, { status: 404 });
  return json(
    {
      clientName: info.clientName,
      redirectHost: info.redirectHost,
      mcpHost: back.host,
      cancel: back.href.replace(/\/bunker$/, ""),
    },
    { headers: NO_STORE },
  );
};

export const POST: RequestHandler = async ({ cookies, request }) => {
  const ctx = authContext();
  if (!ctx.signer) {
    return json(
      {
        error:
          "This server does not keep keys for its users, so it cannot connect an MCP client. Use your own signer app instead.",
      },
      { status: 404 },
    );
  }
  const session = await readSession(cookies.get(SESSION_COOKIE), ctx.session);
  if (!session) return json({ error: "Not signed in" }, { status: 401 });
  if (!perSubject.hit(session.claims.sub ?? "")) {
    return json({ error: "Too many requests" }, { status: 429 });
  }
  let body: { returnTo?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const back = mcpReturnUrl(body.returnTo, env.HOLONS_MCP_PUBLIC_URL);
  if (!back) return json({ error: UNTRUSTED }, { status: 400 });
  const info = await fetchMcpPending(back);
  if (!info) return json({ error: EXPIRED }, { status: 404 });
  try {
    const res = await authorizeSessionClient(
      ctx.signer,
      session.identity,
      info.clientPubkey,
      {
        policy: ctx.session.policy,
        claims: session.claims,
      },
    );
    back.searchParams.set("bunker", res.bunker);
    // The MCP grant must not outlive the signer's: it ends when this does.
    if (res.expiresAt)
      back.searchParams.set("expires_at", String(res.expiresAt));
    return json({ redirect: back.href }, { headers: NO_STORE });
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    console.error("[auth] MCP signer authorize failed:", msg);
    const clientError = /clientPubkey|own key|suspended|another subject/.test(
      msg,
    );
    return json(
      {
        error: clientError
          ? msg
          : "The signer could not authorize this connection.",
      },
      { status: clientError ? 400 : 502 },
    );
  }
};
