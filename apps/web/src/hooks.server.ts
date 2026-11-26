// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server hooks: API rate limiting / session requirement, and error tracking.

import type { Handle, HandleServerError } from "@sveltejs/kit";
import { apiGuard, reporter } from "$lib/server/ops";
import { authContext } from "$lib/server/auth/context";
import {
  SESSION_COOKIE,
  verifySessionIdentity,
} from "$lib/server/auth/session";

export const handle: Handle = async ({ event, resolve }) => {
  const path = event.url.pathname;
  if (path.startsWith("/api/")) {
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
      // auto-login in /api/auth/session.
      isAuthenticated: async () =>
        !import.meta.env.PROD ||
        !!(await verifySessionIdentity(
          event.cookies.get(SESSION_COOKIE),
          authContext().session,
        )),
    });
    if (blocked) return blocked;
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
