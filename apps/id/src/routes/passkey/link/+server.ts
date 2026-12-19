// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /passkey/link — an app adds the passkey it just made to the account
// it is signed in to: both keys sign (@holons/core/auth passkey-signin.ts).

import type { RequestHandler } from "./$types";
import { linkPasskey } from "@holons/auth-server";
import { passkeyCall, passkeyPreflight } from "$lib/server/passkey";

export const OPTIONS: RequestHandler = passkeyPreflight;

export const POST: RequestHandler = (event) =>
  passkeyCall(event, (body, ctx, url) =>
    linkPasskey(body, {
      url,
      signer: ctx.auth.signer,
      store: ctx.auth.session.store,
    }),
  );
