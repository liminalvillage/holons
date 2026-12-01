// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Client error tracking. Unhandled client errors are forwarded to our own
// /api/client-error, which scrubs them and relays to Sentry only when
// SENTRY_DSN is configured server-side. The DSN never reaches the browser.

import type { HandleClientError } from "@sveltejs/kit";
import { apiFetch, isNative } from "$lib/native/api";

let sent = 0;

export const handleError: HandleClientError = ({ error, status }) => {
  if (status === 404 || sent >= 5) return; // cap per page load
  sent++;
  try {
    const e = error instanceof Error ? error : new Error(String(error));
    const body = JSON.stringify({
      name: e.name,
      message: e.message,
      stack: e.stack,
      path: location.pathname,
    });
    // The app posts cross-origin, where a beacon cannot ask for CORS.
    if (isNative || !navigator.sendBeacon?.("/api/client-error", body)) {
      void apiFetch("/api/client-error", {
        method: "POST",
        body,
        keepalive: true,
      }).catch(() => undefined);
    }
  } catch {
    /* reporting must never throw */
  }
};
