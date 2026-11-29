// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /api/auth/config — which sign-in methods this server offers and the
// edition flags the UI must honour (key export, custodial-only). Public and
// non-secret: provider ids/labels only, never client ids or secrets. `tenant`
// names the relay tier and, on the shared tier, the disclosure the admin UI shows.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { env } from "$env/dynamic/private";
import { resolveTenant, tenantPublicInfo } from "@holons/core/tenant";
import { withEdition } from "$lib/editionEnv";
import { authContext, publicConfigOf } from "$lib/server/auth/context";

/** The tier (community, private or shared relay) and, for shared, what the relay sees. Null when the tenant env is misconfigured. */
function tenantInfo() {
  try {
    return tenantPublicInfo(resolveTenant({ env: withEdition(env) }));
  } catch {
    return null;
  }
}

export const GET: RequestHandler = async () => {
  return json(
    { ...publicConfigOf(authContext()), tenant: tenantInfo() },
    {
      headers: { "Cache-Control": "no-store" },
    },
  );
};
