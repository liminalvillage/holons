// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /api/health — liveness for uptime probes (see docs/runbooks/operations.md).
// 200 {status:"ok"} when the server can answer; 503 only when a configured
// check is down. `?deep=1` additionally probes HEALTH_RELAY_URL.
// The body carries no secrets, hostnames or configuration.

import { env } from "$env/dynamic/private";
import type { RequestHandler } from "./$types";
import {
  buildHealthReport,
  healthHttpStatus,
  type HealthCheck,
} from "@holons/core/ops";
import { startedAt } from "$lib/server/ops";

/** TCP/HTTP reachability of the relay named by HEALTH_RELAY_URL (wss/ws → HEAD over https/http). */
const relayCheck: HealthCheck = async () => {
  const raw = env.HEALTH_RELAY_URL?.trim();
  if (!raw) return { status: "ok", detail: "not configured" };
  try {
    const u = new URL(raw.replace(/^ws/, "http"));
    const r = await fetch(u.origin, {
      method: "HEAD",
      signal: AbortSignal.timeout(2500),
    });
    return r.status < 500
      ? { status: "ok" }
      : { status: "degraded", detail: `http ${r.status}` };
  } catch {
    return { status: "degraded", detail: "unreachable" };
  }
};

export const GET: RequestHandler = async ({ url }) => {
  const report = await buildHealthReport({
    service: "kiosk",
    version: env.COMMIT_REF || env.SENTRY_RELEASE,
    startedAt,
    checks: url.searchParams.has("deep") ? { relay: relayCheck } : {},
  });
  return new Response(JSON.stringify(report), {
    status: healthHttpStatus(report),
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
};
