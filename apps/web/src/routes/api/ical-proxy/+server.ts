// SPDX-License-Identifier: AGPL-3.0-or-later
import { error, type RequestHandler } from "@sveltejs/kit";
import { safeFetch, SsrfError } from "@holons/core/ops";

// Server-side proxy for iCal feeds. Needed because most calendar providers
// (Google Calendar, Apple iCloud) do not send CORS headers, so the browser
// can't fetch them directly.
//
// Hardened against SSRF: http/https/webcal only, no credentials, ports
// 80/443, the host (and every redirect hop) must resolve to public
// addresses, 5 MiB / 10 s limits. The API guard (hooks.server.ts) rate-limits
// it and, in the business edition, requires a signed-in session.
const MAX_ICS_BYTES = 5 * 1024 * 1024;

export const GET: RequestHandler = async ({ url }) => {
  const target = url.searchParams.get("url");
  if (!target) throw error(400, "Missing url query parameter");

  // Convert webcal→https before validating.
  let fetchUrl: URL;
  try {
    fetchUrl = new URL(target);
  } catch {
    throw error(400, "Invalid url");
  }
  if (fetchUrl.protocol === "webcal:") {
    fetchUrl.protocol = "https:";
  }

  let upstream;
  try {
    upstream = await safeFetch(fetchUrl, {
      headers: { Accept: "text/calendar, text/plain, */*" },
      maxBytes: MAX_ICS_BYTES,
      timeoutMs: 10_000,
    });
  } catch (e) {
    if (e instanceof SsrfError) throw error(e.status, e.message);
    throw error(502, "Upstream fetch failed");
  }

  if (!upstream.ok) {
    throw error(upstream.status, `Upstream responded ${upstream.status}`);
  }

  return new Response(new TextDecoder().decode(upstream.body), {
    status: 200,
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "x-content-type-options": "nosniff",
      // Cache briefly so rapid reloads don't hammer upstream.
      "cache-control": "private, max-age=300",
    },
  });
};
