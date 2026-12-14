// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server hooks: API rate limiting / session requirement, no framing of
// consent pages, and error tracking.

import type { Handle, HandleServerError } from "@sveltejs/kit";
import { apiGuard, reporter } from "$lib/server/ops";
import { authContext } from "$lib/server/auth/context";
import {
  SESSION_COOKIE,
  verifySessionIdentity,
} from "$lib/server/auth/session";
import {
  bearerToken,
  mediaUrlAuthorized,
  nativeCorsHeaders,
} from "@holons/auth-server";

/** Add the native apps' CORS headers to a response (none for browsers). */
function withCors(response: Response, cors: Record<string, string>): Response {
  if (!cors["Access-Control-Allow-Origin"]) return response;
  try {
    for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
    return response;
  } catch {
    // Immutable headers (a fetched/redirect Response): copy it.
    const copy = new Response(response.body, response);
    for (const [k, v] of Object.entries(cors)) copy.headers.set(k, v);
    return copy;
  }
}

export const handle: Handle = async ({ event, resolve }) => {
  const path = event.url.pathname;
  if (path.startsWith("/api/")) {
    // The native apps (capacitor://localhost, https://localhost) call the
    // deploy cross-origin and carry their session as a bearer token
    // (lib/native/api.ts). Answer their preflight, and let every route read
    // the bearer exactly where it reads the cookie.
    const cors = nativeCorsHeaders(event.request.headers.get("origin"));
    if (
      event.request.method === "OPTIONS" &&
      cors["Access-Control-Allow-Origin"]
    )
      return new Response(null, { status: 204, headers: cors });
    const bearer = bearerToken(event.request.headers.get("authorization"));
    if (bearer && !event.cookies.get(SESSION_COOKIE))
      event.cookies.set(SESSION_COOKIE, bearer, { path: "/" });
    let clientKey = "unknown";
    try {
      clientKey = event.getClientAddress();
    } catch {
      /* no address available (prerender) — share one bucket */
    }
    const blocked = await apiGuard({
      path,
      clientKey,
      // Non-production builds skip the session gate, matching the dev
      // auto-login in /api/auth/session. A media route also opens to a
      // signed URL: the app's <img> tags cannot send the bearer
      // (/api/auth/media-grant; @holons/core/auth media-url.ts).
      isAuthenticated: async () =>
        !import.meta.env.PROD ||
        mediaUrlAuthorized(event.url, authContext().jwtSecret) ||
        !!(await verifySessionIdentity(
          event.cookies.get(SESSION_COOKIE),
          authContext().session,
        )),
    });
    if (blocked) return withCors(blocked, cors);
    return withCors(await resolve(event), cors);
  }
  if (path.startsWith("/mcp/") || path.startsWith("/apps/")) {
    // Consent pages (/mcp/connect, /apps/connect): never inside another site's frame, on
    // any host (netlify.toml covers Netlify; this covers adapter-node).
    const response = await resolve(event);
    try {
      response.headers.set("X-Frame-Options", "DENY");
      response.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
      return response;
    } catch {
      const copy = new Response(response.body, response);
      copy.headers.set("X-Frame-Options", "DENY");
      copy.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
      return copy;
    }
  }
  return resolve(event);
};

export const handleError: HandleServerError = async ({
  error,
  event,
  status,
}) => {
  // 404s are noise, not errors.
  if (status !== 404) {
    await reporter.captureException(error, {
      route: event.route.id ?? undefined,
      method: event.request.method,
      url: event.url.origin + event.url.pathname,
    });
  }
};
