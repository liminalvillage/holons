// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { buildHealthReport, healthHttpStatus } from './health.js';

describe('buildHealthReport', () => {
  it('is ok with no checks', async () => {
    const r = await buildHealthReport({ service: 'web', startedAt: Date.now() - 5000 });
    expect(r.status).toBe('ok');
    expect(r.uptimeS).toBeGreaterThanOrEqual(4);
    expect(healthHttpStatus(r)).toBe(200);
  });

  it('takes the worst check status; down maps to 503', async () => {
    const r = await buildHealthReport({
      service: 'web',
      checks: {
        a: async () => ({ status: 'ok' }),
        b: async () => ({ status: 'degraded', detail: '1/2 relays' }),
        c: async () => {
          throw new Error('secret-host.internal refused');
        },
      },
    });
    expect(r.status).toBe('down');
    expect(r.checks.c).toMatchObject({ status: 'down', detail: 'error' });
    expect(JSON.stringify(r)).not.toContain('secret-host');
    expect(healthHttpStatus(r)).toBe(503);
  });

  it('times out slow checks', async () => {
    const r = await buildHealthReport({
      service: 'web',
      timeoutMs: 20,
      checks: { slow: () => new Promise(() => undefined) },
    });
    expect(r.checks.slow).toMatchObject({ status: 'down', detail: 'timeout' });
  });
});
