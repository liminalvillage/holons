// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /account/key {client_pubkey} — "Save my key": the account's key,
// sealed to a key this browser just made (core `openReleasedKey`). Only for
// the person signed in here, a moment ago, from this page.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { provenOfSession } from "@holons/auth-server";
import { idContext, ready } from "$lib/server/context";
import { currentSession, isRecent } from "$lib/server/who";

export const POST: RequestHandler = async (event) => {
  const ctx = idContext();
  const no = (status: number, error: string) => json({ error }, { status });
  // The session cookie is SameSite=Lax, so another site's POST arrives
  // without it; the origin is checked all the same.
  if (event.request.headers.get("origin") !== event.url.origin)
    return no(403, "forbidden");
  if (!ready(ctx)) return no(503, "unavailable");
  if (!ctx.limits.keyByIp.hit(event.getClientAddress())) return no(429, "rate");
  const session = await currentSession(event.cookies, ctx);
  const proven = session ? provenOfSession(session.identity) : null;
  if (!session || !proven) return no(401, "signed-out");
  if (!isRecent(session)) return no(403, "stale");
  let clientPubkey = "";
  try {
    clientPubkey = String(
      (await event.request.json())?.client_pubkey ?? "",
    ).toLowerCase();
  } catch {
    /* refused below */
  }
  if (!/^[0-9a-f]{64}$/.test(clientPubkey)) return no(400, "bad-request");
  const account = await ctx.auth.signer.resolveSignIn(proven.signIn);
  if (!account || account.status !== "active") return no(404, "no-account");
  try {
    const released = await ctx.auth.signer.release({
      subject: account.account,
      clientPubkey,
    });
    return json(released);
  } catch (err) {
    console.error("[id] key release refused:", (err as Error)?.message);
    return no(503, "unavailable");
  }
};
