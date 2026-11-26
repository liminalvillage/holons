// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /api/auth/config — which sign-in methods this server offers and the
// edition flags the UI must honour (key export, custodial-only). Public and
// non-secret: provider ids/labels only, never client ids or secrets.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { authContext, publicConfigOf } from "$lib/server/auth/context";

export const GET: RequestHandler = async () => {
  return json(publicConfigOf(authContext()), {
    headers: { "Cache-Control": "no-store" },
  });
};
