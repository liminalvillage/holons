// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A tiny in-process fixed-window limiter for auth endpoints (magic-link
// sends). Per instance only — a shared limiter belongs with the shared
// revocation store on multi-instance deployments.

export interface RateLimiter {
  /** True when the key may proceed (and counts the hit). */
  hit(key: string): boolean;
}

export function createRateLimiter(opts: {
  limit: number;
  windowMs: number;
  now?: () => number;
}): RateLimiter {
  const now = opts.now ?? Date.now;
  const hits = new Map<string, { start: number; count: number }>();
  return {
    hit(key) {
      const t = now();
      if (hits.size > 10_000) {
        for (const [k, v] of hits)
          if (t - v.start >= opts.windowMs) hits.delete(k);
      }
      const h = hits.get(key);
      if (!h || t - h.start >= opts.windowMs) {
        hits.set(key, { start: t, count: 1 });
        return true;
      }
      if (h.count >= opts.limit) return false;
      h.count++;
      return true;
    },
  };
}
