// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /api/auth/media-grant — the native app's key for signing media URLs
// (/api/image, /api/avatar), which the Business edition keeps behind a
// session an <img> cannot send. Bound to this session's subject, scoped to
// the media routes, short-lived; it never contains the session token. Rules:
// @holons/core/auth media-url.ts, server half @holons/auth-server media.ts.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { mediaGrantFor } from "@holons/auth-server";
import { readSession, SESSION_COOKIE } from "$lib/server/auth/session";
import { authContext } from "$lib/server/auth/context";

export const GET: RequestHandler = async ({ cookies }) => {
  const ctx = authContext();
  const session = await readSession(cookies.get(SESSION_COOKIE), ctx.session);
  const grant = mediaGrantFor(session?.identity, ctx.jwtSecret);
  if (!grant) return json({ error: "Sign in required." }, { status: 401 });
  return json({ grant }, { headers: { "cache-control": "no-store" } });
};
