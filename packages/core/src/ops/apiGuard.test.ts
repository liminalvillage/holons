// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import { createApiGuard, createApiGuardFromEnv, editionFromEnv } from './apiGuard.js';

describe('editionFromEnv', () => {
  it('defaults to community', () => {
    expect(editionFromEnv({})).toBe('community');
    expect(editionFromEnv({ HOLONS_EDITION: ' org ' })).toBe('org');
    expect(editionFromEnv({ HOLONS_EDITION: 'Business' })).toBe('org');
    expect(editionFromEnv({ VITE_HOLONS_EDITION: 'org' })).toBe('org');
    expect(editionFromEnv({ HOLONS_EDITION: 'enterprise' })).toBe('community');
  });
});

describe('createApiGuard', () => {
  it('429s with Retry-After once a route is over its limit', async () => {
    const g = createApiGuard({ rules: [{ prefix: '/api/auth', windowMs: 60_000, max: 1 }], now: () => 0 });
    const req = { path: '/api/auth/key', clientKey: 'ip', isAuthenticated: async () => false };
    expect(await g(req)).toBeNull();
    const res = await g(req);
    expect(res?.status).toBe(429);
    expect(res?.headers.get('retry-after')).toBe('60');
  });

  it('requires a session on protected prefixes only', async () => {
    const g = createApiGuard({ rules: [], protectedPrefixes: ['/api/ical-proxy'] });
    const anon = vi.fn(async () => false);
    expect((await g({ path: '/api/ical-proxy', clientKey: 'k', isAuthenticated: anon }))?.status).toBe(401);
    expect(await g({ path: '/api/ical-proxy', clientKey: 'k', isAuthenticated: async () => true })).toBeNull();
    anon.mockClear();
    expect(await g({ path: '/api/other', clientKey: 'k', isAuthenticated: anon })).toBeNull();
    expect(anon).not.toHaveBeenCalled();
  });

  it('community env: no auth requirement; business env: auth required', async () => {
    const anon = { path: '/api/image', clientKey: 'k', isAuthenticated: async () => false };
    expect(await createApiGuardFromEnv({})(anon)).toBeNull();
    expect((await createApiGuardFromEnv({ HOLONS_EDITION: 'org' })(anon))?.status).toBe(401);
  });

  it('API_AUTH_PREFIXES overrides; surfaces can narrow the business list', async () => {
    const anon = (path: string) => ({ path, clientKey: 'k', isAuthenticated: async () => false });
    const narrow = createApiGuardFromEnv({ HOLONS_EDITION: 'org' }, { businessPrefixes: ['/api/ai'] });
    expect(await narrow(anon('/api/image'))).toBeNull();
    expect((await narrow(anon('/api/ai/x')))?.status).toBe(401);
    const explicit = createApiGuardFromEnv({ API_AUTH_PREFIXES: '/api/image' });
    expect((await explicit(anon('/api/image')))?.status).toBe(401);
  });

  it('RATE_LIMIT_OFF=1 disables limits', async () => {
    const g = createApiGuardFromEnv({ RATE_LIMIT_OFF: '1' });
    for (let i = 0; i < 100; i++) {
      expect(await g({ path: '/api/auth/key', clientKey: 'k', isAuthenticated: async () => true })).toBeNull();
    }
  });
});
