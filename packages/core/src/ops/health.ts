// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Health report shared by the web/kiosk `/api/health` routes and the Telegram
// bot's health server. Liveness (`ok`) is always cheap and dependency-free;
// optional named checks (relay reachability, ...) make it a readiness probe.
// The payload never contains secrets, hostnames or config values.

export type HealthStatus = 'ok' | 'degraded' | 'down';

export interface HealthCheckResult {
  status: HealthStatus;
  /** Short, non-sensitive detail (`timeout`, `3/4 relays`). */
  detail?: string;
  ms?: number;
}

export type HealthCheck = () => Promise<HealthCheckResult>;

export interface HealthReport {
  status: HealthStatus;
  service: string;
  version?: string;
  uptimeS: number;
  time: string;
  checks: Record<string, HealthCheckResult>;
}

export interface HealthOptions {
  service: string;
  version?: string;
  checks?: Record<string, HealthCheck>;
  /** Per-check timeout in ms. Default 3000. */
  timeoutMs?: number;
  startedAt?: number;
  now?: () => number;
}

const RANK: Record<HealthStatus, number> = { ok: 0, degraded: 1, down: 2 };

/** HTTP status for a report: 200 for ok/degraded, 503 for down. */
export function healthHttpStatus(r: HealthReport): number {
  return r.status === 'down' ? 503 : 200;
}

export async function buildHealthReport(opts: HealthOptions): Promise<HealthReport> {
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? 3000;
  const checks: Record<string, HealthCheckResult> = {};
  await Promise.all(
    Object.entries(opts.checks ?? {}).map(async ([name, fn]) => {
      const t0 = now();
      try {
        const res = await Promise.race([
          fn(),
          new Promise<HealthCheckResult>((resolve) =>
            setTimeout(() => resolve({ status: 'down', detail: 'timeout' }), timeoutMs).unref?.(),
          ),
        ]);
        checks[name] = { ...res, ms: now() - t0 };
      } catch {
        checks[name] = { status: 'down', detail: 'error', ms: now() - t0 };
      }
    }),
  );
  let status: HealthStatus = 'ok';
  for (const c of Object.values(checks)) if (RANK[c.status] > RANK[status]) status = c.status;
  return {
    status,
    service: opts.service,
    version: opts.version,
    uptimeS: Math.round((now() - (opts.startedAt ?? now())) / 1000),
    time: new Date(now()).toISOString(),
    checks,
  };
}
