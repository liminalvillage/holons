// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/client-error — relay for browser errors (see hooks.client.ts).
// Rate-limited by the API guard; body is size-capped and scrubbed by the
// reporter. 204 always (a reporting endpoint must never produce errors), and
// a no-op unless SENTRY_DSN is set.

import type { RequestHandler } from "./$types";
import { reporter } from "$lib/server/ops";

const MAX_BODY = 8 * 1024;

export const POST: RequestHandler = async ({ request }) => {
  if (reporter.enabled) {
    try {
      const raw = await request.text();
      if (raw.length <= MAX_BODY) {
        const b = JSON.parse(raw) as Record<string, unknown>;
        const err = new Error(
          String(b.message ?? "client error").slice(0, 500),
        );
        err.name = String(b.name ?? "Error").slice(0, 100);
        err.stack = String(b.stack ?? "").slice(0, 4000);
        await reporter.captureException(err, {
          route: typeof b.path === "string" ? b.path.slice(0, 200) : undefined,
          tags: { origin: "browser" },
        });
      }
    } catch {
      /* malformed report — drop it */
    }
  }
  return new Response(null, { status: 204 });
};
