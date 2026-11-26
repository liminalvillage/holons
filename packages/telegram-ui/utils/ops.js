// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * @fileoverview Operations wiring for the bot: optional Sentry error tracking
 * (enabled only when SENTRY_DSN is set; PII/secrets scrubbed) and a small
 * health endpoint for uptime probes (enabled only when BOT_HEALTH_PORT is set).
 * All logic lives in @holons/core/ops.
 * @module utils/ops
 */
import http from 'node:http';
import {
  buildHealthReport,
  createErrorReporter,
  healthHttpStatus,
} from '@holons/core/ops';
import { log } from './logger.js';

const startedAt = Date.now();

/** Error reporter — a silent no-op unless SENTRY_DSN is set. */
export const reporter = createErrorReporter({
  dsn: process.env.SENTRY_DSN,
  service: 'telegram-bot',
  environment:
    process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'production',
  release: process.env.SENTRY_RELEASE,
});

/**
 * Report an error without ever throwing or blocking the caller.
 * @param {unknown} error
 * @param {{ route?: string, tags?: Record<string,string>, extra?: Record<string, unknown> }} [ctx]
 */
export function reportError(error, ctx = {}) {
  if (!reporter.enabled) return;
  reporter.captureException(error, ctx).catch(() => undefined);
}

/**
 * Start the health server. Returns the http.Server, or null when
 * BOT_HEALTH_PORT is unset. `GET /health` → 200/503 JSON; the Telegram check
 * calls getMe (cheap, proves the token and Telegram reachability).
 * @param {{ telegram?: { getMe: () => Promise<unknown> } } | null} telebot
 * @param {{ port?: number|string, host?: string }} [opts]
 */
export function startBotHealthServer(telebot, opts = {}) {
  const port = Number(opts.port ?? process.env.BOT_HEALTH_PORT);
  if (!port) return null;
  const host = opts.host ?? process.env.BOT_HEALTH_HOST ?? '0.0.0.0';

  const checks = telebot?.telegram
    ? {
        telegram: async () => {
          await telebot.telegram.getMe();
          return { status: 'ok' };
        },
      }
    : {};

  const server = http.createServer(async (req, res) => {
    const path = (req.url || '').split('?')[0];
    if (req.method !== 'GET' || (path !== '/health' && path !== '/')) {
      res.writeHead(404).end();
      return;
    }
    const report = await buildHealthReport({
      service: 'telegram-bot',
      version: process.env.SENTRY_RELEASE,
      startedAt,
      checks,
    });
    res.writeHead(healthHttpStatus(report), {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify(report));
  });
  server.on('error', e =>
    log.error('Bot health server error', { error: e.message })
  );
  server.listen(port, host, () =>
    log.info('Bot health server listening', { port })
  );
  server.unref();
  return server;
}
