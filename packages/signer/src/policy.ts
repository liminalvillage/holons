// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// What a client may have signed: kinds per role (the table is core's,
// `@holons/core/auth` `signerKindsFor`) and token-bucket rate limits per
// client key and per subject.

import { signerKindsFor } from '@holons/core/auth';

export interface SignerPolicy {
  /** Role → allowed kinds overrides (default: core's SIGNER_ROLE_KINDS). */
  roleKinds?: Partial<Record<string, readonly number[]>>;
  /** Operations per minute per client key (sign + encrypt + decrypt). Default 240. */
  perClientPerMinute?: number;
  /** Operations per minute per subject across all its clients. Default 600. */
  perSubjectPerMinute?: number;
  /** Longest a client authorization may live, seconds. Default 7 days. */
  maxClientTtlS?: number;
}

export const DEFAULT_POLICY: Required<SignerPolicy> = {
  roleKinds: {},
  perClientPerMinute: 240,
  perSubjectPerMinute: 600,
  maxClientTtlS: 7 * 24 * 3600,
};

export function kindAllowed(policy: SignerPolicy, role: string, kind: number): boolean {
  return Number.isInteger(kind) && signerKindsFor(role, policy.roleKinds ?? {}).includes(kind);
}

/** A token bucket per key: `take(key)` is false once the minute's budget is spent. */
export function createRateLimiter(perMinute: number, now: () => number = Date.now) {
  const buckets = new Map<string, { tokens: number; at: number }>();
  const rate = perMinute / 60_000;
  return {
    take(key: string): boolean {
      if (!(perMinute > 0)) return true;
      const t = now();
      const b = buckets.get(key) ?? { tokens: perMinute, at: t };
      b.tokens = Math.min(perMinute, b.tokens + (t - b.at) * rate);
      b.at = t;
      if (b.tokens < 1) {
        buckets.set(key, b);
        return false;
      }
      b.tokens -= 1;
      buckets.set(key, b);
      if (buckets.size > 50_000) buckets.delete(buckets.keys().next().value as string);
      return true;
    },
  };
}
