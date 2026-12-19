// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /passkey/open — an app signs in with a passkey: the account that
// passkey was added to, its key sealed to the device key the request names.
// 404 `unknown_passkey` when it opens none: the passkey is then an identity
// of its own, and the app carries on with that.

import type { RequestHandler } from "./$types";
import { openWithPasskey } from "@holons/auth-server";
import { passkeyCall, passkeyPreflight } from "$lib/server/passkey";

export const OPTIONS: RequestHandler = passkeyPreflight;

export const POST: RequestHandler = (event) =>
  passkeyCall(event, (body, ctx, url) =>
    openWithPasskey(body, {
      url,
      clients: ctx.clients,
      signer: ctx.auth.signer,
      store: ctx.auth.session.store,
    }),
  );
