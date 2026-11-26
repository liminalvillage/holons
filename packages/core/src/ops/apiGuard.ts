// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// One request guard for every server surface: per-route rate limiting plus an
// optional session requirement on selected prefixes. The apps call it from
// their SvelteKit `handle` hook and only supply how to read the client
// address and how to verify a session; the rules live here.
//
// Edition: community deployments keep their existing behaviour (rate limits
// only). Setting HOLONS_EDITION=business additionally requires a signed-in
// session on the proxy/media endpoints (PROTECTED_PREFIXES).

import { DEFAULT_RATE_RULES, createRouteLimiter, type RateRule } from './ratelimit.js';

export type Edition = 'community' | 'business';

type Env = Record<string, string | undefined>;

export function editionFromEnv(env: Env): Edition {
  return (env.HOLONS_EDITION ?? '').trim().toLowerCase() === 'business' ? 'business' : 'community';
}

/** Endpoints that fetch/stream third-party content or spend money (AI). */
export const BUSINESS_PROTECTED_PREFIXES = [
  '/api/ical-proxy',
  '/api/image',
  '/api/avatar',
  '/api/ai',
  '/api/opencollective',
];

export interface ApiGuardOptions {
  rules?: RateRule[];
  /** Prefixes that need an authenticated session. */
  protectedPrefixes?: string[];
  now?: () => number;
}

export type ApiGuard = (req: {
  path: string;
  clientKey: string;
  /** Lazily verifies the session; only called for protected prefixes. */
  isAuthenticated: () => Promise<boolean>;
}) => Promise<Response | null>;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** Returns a Response to short-circuit with (401/429), or null to proceed. */
export function createApiGuard(opts: ApiGuardOptions = {}): ApiGuard {
  const limiter = createRouteLimiter(opts.rules ?? DEFAULT_RATE_RULES, opts.now);
  const protectedPrefixes = opts.protectedPrefixes ?? [];
  return async ({ path, clientKey, isAuthenticated }) => {
    const verdict = limiter.check(path, clientKey);
    if (verdict && !verdict.ok) {
      return json(429, { error: 'Too many requests. Try again shortly.' }, { 'retry-after': String(verdict.retryAfterS) });
    }
    if (protectedPrefixes.some((p) => path === p || path.startsWith(p + '/')) && !(await isAuthenticated())) {
      return json(401, { error: 'Sign in required.' });
    }
    return null;
  };
}

/**
 * Guard configured from env:
 *   HOLONS_EDITION=business   session required on `businessPrefixes`
 *   API_AUTH_PREFIXES=a,b     explicit comma list; overrides the edition default
 *   RATE_LIMIT_OFF=1          disable rate limits
 * Surfaces with public read-only views (the kiosk) pass a narrower
 * `businessPrefixes`.
 */
export function createApiGuardFromEnv(
  env: Env,
  opts: { businessPrefixes?: string[] } = {},
): ApiGuard {
  const business = editionFromEnv(env) === 'business';
  const explicit = (env.API_AUTH_PREFIXES ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  return createApiGuard({
    rules: env.RATE_LIMIT_OFF === '1' ? [] : DEFAULT_RATE_RULES,
    protectedPrefixes: explicit.length
      ? explicit
      : business
        ? (opts.businessPrefixes ?? BUSINESS_PROTECTED_PREFIXES)
        : [],
  });
}
