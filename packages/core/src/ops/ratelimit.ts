// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Fixed-window in-memory rate limiter. Per process: on a multi-instance or
// serverless deploy each instance counts separately, so the effective limit
// is `max x instances`. Put an edge limiter (CDN/WAF) in front for a hard
// global cap; this is the application-level backstop.

export interface RateLimitOptions {
  /** Window length in ms. */
  windowMs: number;
  /** Max requests per key per window. */
  max: number;
  /** Clock (tests). */
  now?: () => number;
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  /** Seconds until the window resets (always >= 1). */
  retryAfterS: number;
}

export interface RateLimiter {
  check(key: string): RateLimitResult;
}

export function createRateLimiter(opts: RateLimitOptions): RateLimiter {
  const now = opts.now ?? Date.now;
  const hits = new Map<string, { start: number; count: number }>();
  let lastSweep = now();
  return {
    check(key) {
      const t = now();
      if (t - lastSweep > opts.windowMs) {
        for (const [k, v] of hits) if (t - v.start >= opts.windowMs) hits.delete(k);
        lastSweep = t;
      }
      let slot = hits.get(key);
      if (!slot || t - slot.start >= opts.windowMs) {
        slot = { start: t, count: 0 };
        hits.set(key, slot);
      }
      slot.count++;
      const retryAfterS = Math.max(1, Math.ceil((slot.start + opts.windowMs - t) / 1000));
      return { ok: slot.count <= opts.max, remaining: Math.max(0, opts.max - slot.count), retryAfterS };
    },
  };
}

export interface RateRule {
  /** Path prefix, e.g. `/api/auth`. First matching rule wins. */
  prefix: string;
  windowMs: number;
  max: number;
}

/**
 * Per-path-prefix limiter set. `check(path, key)` returns null when no rule
 * covers the path (unlimited), else the limiter verdict.
 */
export function createRouteLimiter(rules: RateRule[], now?: () => number) {
  const built = rules.map((r) => ({
    prefix: r.prefix,
    max: r.max,
    limiter: createRateLimiter({ windowMs: r.windowMs, max: r.max, now }),
  }));
  return {
    check(path: string, key: string): (RateLimitResult & { limit: number }) | null {
      const rule = built.find((r) => path === r.prefix || path.startsWith(r.prefix + '/'));
      if (!rule) return null;
      return { ...rule.limiter.check(key), limit: rule.max };
    },
  };
}

/** Default Business-edition rules (per client key, per minute). */
export const DEFAULT_RATE_RULES: RateRule[] = [
  { prefix: '/api/auth', windowMs: 60_000, max: 20 },
  { prefix: '/api/ai', windowMs: 60_000, max: 12 },
  { prefix: '/api/ical-proxy', windowMs: 60_000, max: 30 },
  { prefix: '/api/image', windowMs: 60_000, max: 300 },
  { prefix: '/api/avatar', windowMs: 60_000, max: 300 },
  { prefix: '/api/client-error', windowMs: 60_000, max: 10 },
];
