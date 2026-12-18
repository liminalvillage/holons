// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /config?client_id=<app> — what an app's own sign-in sheet needs to
// draw its buttons: the methods this server can finish for that app, and the
// vault's public key (to seal a key the person brings). Nothing secret, so
// any origin may read it.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { idContext } from "$lib/server/context";
import { methodsFor } from "$lib/server/who";

const OPEN = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=60",
};

export const GET: RequestHandler = ({ url }) => {
  const ctx = idContext();
  const app = ctx.clients.get(url.searchParams.get("client_id") ?? "");
  if (!app)
    return json({ error: "invalid_client" }, { status: 404, headers: OPEN });
  const m = methodsFor(ctx, app);
  return json(
    {
      name: ctx.name,
      client: { id: app.id, name: app.name, custody: app.custody },
      methods: [
        ...(m.email ? ["email"] : []),
        ...m.providers.map((p) => p.id),
        ...(m.telegram ? ["telegram"] : []),
        ...m.chats.map((c) => c.id),
      ],
      // Every method but email and Telegram, named: an app draws a button for each.
      providers: [...m.providers, ...m.chats],
      // Device-custody apps only: a person may bring their key, sealed to this.
      vault_pubkey: app.custody === "device" ? ctx.auth.signerPubkey : null,
      // Our own device-custody apps: a passkey may be added to the account
      // and then sign in by itself (/passkey/link, /passkey/open).
      passkey: app.custody === "device" && app.firstParty === true,
    },
    { headers: OPEN },
  );
};
