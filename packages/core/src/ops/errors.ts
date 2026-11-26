// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Optional error tracking. Disabled (a no-op reporter) unless a Sentry DSN is
// configured. Speaks the Sentry envelope protocol directly over fetch, so it
// adds no dependency and runs in Node (web server, kiosk server, Telegram
// bot). Every event is scrubbed of PII/secrets before it leaves the process.
// To use the full Sentry SDK instead, implement {@link ErrorReporter} with it.

import { scrubString, scrubUrl, scrubValue } from './scrub.js';

export interface ErrorContext {
  /** Request/route/command the error came from. */
  route?: string;
  method?: string;
  url?: string;
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
}

export interface ErrorReporter {
  readonly enabled: boolean;
  captureException(err: unknown, ctx?: ErrorContext): Promise<void>;
  captureMessage(message: string, ctx?: ErrorContext): Promise<void>;
}

export interface ReporterOptions {
  /** Sentry DSN. Empty/undefined disables reporting. */
  dsn?: string;
  environment?: string;
  release?: string;
  /** Surface name: `web`, `kiosk`, `telegram-bot`. */
  service: string;
  fetchImpl?: typeof fetch;
  /** Called when delivery fails (default: silent). */
  onDeliveryError?: (e: unknown) => void;
}

export interface ParsedDsn {
  key: string;
  endpoint: string;
}

/** Parse `https://<key>@<host>/<project>` → envelope endpoint. Null if invalid. */
export function parseDsn(dsn: string): ParsedDsn | null {
  try {
    const u = new URL(dsn);
    const project = u.pathname.replace(/^\/+|\/+$/g, '').split('/').pop();
    if (!u.username || !project || !/^https?:$/.test(u.protocol)) return null;
    const prefix = u.pathname.replace(/\/+[^/]*\/?$/, '');
    return { key: u.username, endpoint: `${u.protocol}//${u.host}${prefix}/api/${project}/envelope/` };
  } catch {
    return null;
  }
}

function frames(stack: string | undefined) {
  if (!stack) return [];
  const out: Array<{ function: string; filename: string; lineno?: number; colno?: number }> = [];
  for (const line of stack.split('\n').slice(1)) {
    const m = line.match(/^\s*at (?:(.*?) \()?(.*?):(\d+):(\d+)\)?$/);
    if (m) out.push({ function: m[1] || '<anonymous>', filename: scrubUrl(m[2]!), lineno: +m[3]!, colno: +m[4]! });
  }
  return out.reverse(); // Sentry wants oldest call first
}

const hex = (n: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Build a scrubbed Sentry event payload (exported for tests). */
export function buildEvent(
  err: unknown,
  ctx: ErrorContext,
  opts: Pick<ReporterOptions, 'service' | 'environment' | 'release'>,
  level: 'error' | 'info' = 'error',
) {
  const e = err instanceof Error ? err : null;
  const event: Record<string, unknown> = {
    event_id: hex(16),
    timestamp: Date.now() / 1000,
    platform: 'node',
    level,
    server_name: opts.service,
    environment: opts.environment ?? 'production',
    release: opts.release,
    tags: { service: opts.service, ...(ctx.route ? { route: ctx.route } : {}), ...ctx.tags },
    extra: ctx.extra ? scrubValue(ctx.extra) : undefined,
    // No cookies, headers, body or query string — URL path only.
    request: ctx.url ? { method: ctx.method, url: scrubUrl(ctx.url) } : undefined,
  };
  if (level === 'error') {
    event.exception = {
      values: [
        {
          type: e?.name ?? 'Error',
          value: scrubString(e?.message ?? String(err)),
          stacktrace: { frames: frames(e?.stack) },
        },
      ],
    };
  } else {
    event.message = scrubString(String(err));
  }
  return event;
}

const NOOP: ErrorReporter = {
  enabled: false,
  async captureException() {},
  async captureMessage() {},
};

export function createErrorReporter(opts: ReporterOptions): ErrorReporter {
  const parsed = opts.dsn ? parseDsn(opts.dsn) : null;
  if (!parsed) return NOOP;
  const doFetch = opts.fetchImpl ?? fetch;
  async function send(event: Record<string, unknown>) {
    const header = JSON.stringify({ event_id: event.event_id, sent_at: new Date().toISOString() });
    const body = `${header}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`;
    try {
      await doFetch(parsed!.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-sentry-envelope',
          'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${parsed!.key}, sentry_client=holons-ops/1`,
        },
        body,
        signal: AbortSignal.timeout(5000),
      });
    } catch (e) {
      opts.onDeliveryError?.(e);
    }
  }
  return {
    enabled: true,
    captureException: (err, ctx = {}) => send(buildEvent(err, ctx, opts)),
    captureMessage: (msg, ctx = {}) => send(buildEvent(msg, ctx, opts, 'info')),
  };
}
