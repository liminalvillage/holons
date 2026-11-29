// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/signer/offboard {org, pubkey} — SHARED tier only. After an
// admin removed a member from the organization, suspend that key at the
// tenant signer (the private tier does this by following the relay's NIP-43
// removal; a shared relay has none). The caller must be a signed-in owner,
// admin or manager of `org`, the key must have joined `org` by its own
// signature and must no longer hold a seat — checked
// against the organization's `_members` fold, never the request body.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { env } from "$env/dynamic/private";
import type { HoloSphere } from "holosphere";
import { createHoloSphere, resolveEnforce } from "@holons/core/holosphere";
import { joinedKeysOf, seatsOf } from "@holons/core/org";
import { resolveTenant, tenantFactoryOptions } from "@holons/core/tenant";
import { withEdition } from "$lib/editionEnv";
import { authContext } from "$lib/server/auth/context";
import { readSession, SESSION_COOKIE } from "$lib/server/auth/session";
import { OffboardRefused, offboardSignerKey } from "$lib/server/auth/offboard";
import { resolveFeedAppName } from "$lib/server/feedEnv";

let reader: HoloSphere | null = null;
/** A read-only, in-memory instance: it only folds the organization's public `_members` log. */
function getReader(): HoloSphere {
  return (reader ??= createHoloSphere({
    appName: resolveFeedAppName(env),
    ...tenantFactoryOptions({ env: withEdition(env) }),
    store: { adapter: "memory" },
    enforce: resolveEnforce(env.HOLOSPHERE_ENFORCE),
  }));
}

export const POST: RequestHandler = async ({ cookies, request }) => {
  const ctx = authContext();
  let shared = false;
  try {
    const t = resolveTenant({ env: withEdition(env) });
    shared = t.relayMode === "shared";
  } catch {
    shared = false;
  }
  if (!shared || !ctx.signer) {
    return json(
      { error: "Not available on this deployment." },
      { status: 404 },
    );
  }
  const session = await readSession(cookies.get(SESSION_COOKIE), ctx.session);
  if (!session) return json({ error: "Not signed in" }, { status: 401 });
  let body: { org?: unknown; pubkey?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const org = String(body.org ?? "").trim();
  if (!org) return json({ error: "org is required" }, { status: 400 });
  try {
    const out = await offboardSignerKey({
      signer: ctx.signer,
      identity: session.identity,
      target: body.pubkey,
      seats: async () => {
        const hs = getReader();
        await hs.resyncSubscriptions().catch(() => {});
        return seatsOf(hs, org);
      },
      // Only a key that joined this organization by its own signature: a
      // steward of any other org (even one founded a minute ago) cannot
      // stage a seat for a victim and suspend it.
      joined: () => joinedKeysOf(getReader(), org),
    });
    return json(out, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (err instanceof OffboardRefused) {
      return json({ error: err.message }, { status: err.status });
    }
    console.error("[auth] signer offboard failed:", (err as Error)?.message);
    return json(
      { error: "The signer could not offboard this key." },
      { status: 502 },
    );
  }
};
