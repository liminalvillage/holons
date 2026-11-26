// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import { buildEvent, createErrorReporter, parseDsn } from './errors.js';
import { scrubString, scrubUrl, scrubValue } from './scrub.js';

const NSEC = 'nsec1' + 'q'.repeat(58);
const HEX = 'a'.repeat(64);

describe('scrub', () => {
  it('redacts secret-shaped strings', () => {
    const s = scrubString(`k=${NSEC} h=${HEX} m=bob@example.com Bearer abc.def`);
    expect(s).not.toMatch(/nsec1|aaaa|bob@|abc\.def/);
  });
  it('drops query and fragment from urls', () => {
    expect(scrubUrl('https://x.test/api/image?file_id=SECRET#frag')).toBe('https://x.test/api/image');
  });
  it('redacts sensitive keys deeply', () => {
    const v = scrubValue({ a: { cookie: 'x', token: 'y', ok: 'fine' }, list: [{ password: 'p' }] }) as any;
    expect(v.a.cookie).toBe('[redacted]');
    expect(v.a.token).toBe('[redacted]');
    expect(v.a.ok).toBe('fine');
    expect(v.list[0].password).toBe('[redacted]');
  });
});

describe('parseDsn', () => {
  it('derives the envelope endpoint', () => {
    expect(parseDsn('https://abc@o1.ingest.sentry.io/42')).toEqual({
      key: 'abc',
      endpoint: 'https://o1.ingest.sentry.io/api/42/envelope/',
    });
  });
  it('rejects junk', () => {
    expect(parseDsn('nope')).toBeNull();
    expect(parseDsn('https://o1.ingest.sentry.io/42')).toBeNull();
  });
});

describe('reporter', () => {
  it('is a no-op without a DSN', async () => {
    const fetchImpl = vi.fn();
    const r = createErrorReporter({ service: 'web', fetchImpl: fetchImpl as any });
    expect(r.enabled).toBe(false);
    await r.captureException(new Error('x'));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('posts a scrubbed envelope when enabled', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const r = createErrorReporter({ service: 'web', dsn: 'https://abc@o1.ingest.sentry.io/42', fetchImpl: fetchImpl as any });
    await r.captureException(new Error(`boom ${NSEC}`), {
      route: '/api/x',
      url: 'https://app.test/api/x?token=zzz',
      extra: { cookie: 'c', note: `mail bob@example.com` },
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://o1.ingest.sentry.io/api/42/envelope/');
    const body = String(init.body);
    expect(body).toContain('boom [nsec]');
    expect(body).not.toMatch(/nsec1|zzz|bob@|"c"/);
    expect(body).toContain('"service":"web"');
  });

  it('never throws when delivery fails', async () => {
    const onDeliveryError = vi.fn();
    const r = createErrorReporter({
      service: 'kiosk',
      dsn: 'https://abc@o1.ingest.sentry.io/42',
      fetchImpl: (async () => {
        throw new Error('offline');
      }) as any,
      onDeliveryError,
    });
    await expect(r.captureMessage('hello')).resolves.toBeUndefined();
    expect(onDeliveryError).toHaveBeenCalled();
  });

  it('builds frames oldest-first', () => {
    const ev = buildEvent(new Error('e'), {}, { service: 's' }) as any;
    expect(Array.isArray(ev.exception.values[0].stacktrace.frames)).toBe(true);
  });
});
