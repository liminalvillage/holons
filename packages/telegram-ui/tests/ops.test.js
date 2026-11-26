// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, afterEach } from 'vitest';
import { startBotHealthServer, reporter } from '../utils/ops.js';

describe('bot ops', () => {
  let server;
  afterEach(() => server?.close());

  it('error reporter is inert without SENTRY_DSN', () => {
    expect(reporter.enabled).toBe(false);
  });

  it('health server is off unless a port is configured', () => {
    expect(startBotHealthServer(null, { port: 0 })).toBeNull();
  });

  it('GET /health reports ok when Telegram answers, 503 when it does not', async () => {
    const ok = { telegram: { getMe: async () => ({ id: 1 }) } };
    server = startBotHealthServer(ok, { port: 38917, host: '127.0.0.1' });
    await new Promise(r => server.once('listening', r));
    let res = await fetch('http://127.0.0.1:38917/health');
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('ok');
    expect((await fetch('http://127.0.0.1:38917/nope')).status).toBe(404);
    server.close();

    const down = {
      telegram: {
        getMe: async () => {
          throw new Error('401 revoked-token-123');
        },
      },
    };
    server = startBotHealthServer(down, { port: 38918, host: '127.0.0.1' });
    await new Promise(r => server.once('listening', r));
    res = await fetch('http://127.0.0.1:38918/health');
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('revoked-token');
  });
});
