// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server session rules: lifetime policy and revocation.
//
// A session is a signed token (the web uses an HS256 JWT cookie) carrying:
//   sub        who (`telegram:<id>`, `email:<addr>`, `oidc:<iss|sub>`, `nostr:<hex>`)
//   jti        this token's id — denylisted on logout
//   sv         the subject's session version when minted — bumping it
//              ("log out everywhere") kills every older token at once
//   auth_time  when the user last actually authenticated — sliding renewals
//              copy it forward, so `absoluteTtlS` caps total session age
//
// Tokens minted before these claims existed carry none of them: `sv` reads as
// 0 (the store's default) and `auth_time` falls back to `iat`, so existing
// sessions keep working unchanged.
//
// The revocation store is an interface: `createMemoryRevocationStore` is the
// single-process default (with a snapshot for file persistence); multi-node
// deployments plug a shared store (Redis, a DB table) behind the same shape.

/** How long sessions live. `absoluteTtlS = 0` means unbounded (sliding only). */
export interface SessionPolicy {
  /** Max inactivity: each renewal pushes expiry to now + idleTtlS. */
  idleTtlS: number;
  /** Max total age since the user last authenticated; 0 = no cap. */
  absoluteTtlS: number;
}

/** Today's behaviour: 30-day sliding window, no absolute cap. */
export const COMMUNITY_SESSION_POLICY: SessionPolicy = Object.freeze({
  idleTtlS: 30 * 24 * 60 * 60,
  absoluteTtlS: 0,
});

/**
 * Business edition default: stay signed in like the community edition (a
 * 30-day sliding window, renewed on every visit), with one fresh sign-in
 * every 90 days. A deployment that wants it tighter sets
 * AUTH_SESSION_IDLE_TTL_S / AUTH_SESSION_MAX_AGE_S.
 */
export const BUSINESS_SESSION_POLICY: SessionPolicy = Object.freeze({
  idleTtlS: 30 * 24 * 60 * 60,
  absoluteTtlS: 90 * 24 * 60 * 60,
});

/** The claims revocation decisions read. Unix seconds throughout. */
export interface SessionClaims {
  sub?: string;
  jti?: string;
  iat?: number;
  exp?: number;
  auth_time?: number;
  sv?: number;
}

export interface SessionRevocationStore {
  /** Current session version of a subject (0 when never bumped). */
  subjectVersion(sub: string): Promise<number>;
  /** Log a subject out everywhere: returns the new version. */
  bumpSubjectVersion(sub: string): Promise<number>;
  /** Is this token id denylisted? */
  isRevoked(jti: string): Promise<boolean>;
  /** Denylist a token id until `expiresAt` (unix s), after which it is dead anyway. */
  revoke(jti: string, expiresAt: number): Promise<void>;
  /**
   * Single-use nonces (magic links): true the FIRST time `nonce` is seen,
   * false after. Remembered until `expiresAt`.
   */
  consume(nonce: string, expiresAt: number): Promise<boolean>;
}

export interface RevocationSnapshot {
  versions: Record<string, number>;
  /** jti or nonce → unix-seconds expiry. */
  denied: Record<string, number>;
}

export interface MemoryRevocationStore extends SessionRevocationStore {
  /** Serializable state (pruned of expired entries) for persistence. */
  snapshot(): RevocationSnapshot;
}

/**
 * In-process store. `onChange` fires after every mutation with a fresh
 * snapshot — the web's file adapter persists through it.
 */
export function createMemoryRevocationStore(
  opts: {
    initial?: Partial<RevocationSnapshot>;
    now?: () => number;
    onChange?: (snap: RevocationSnapshot) => void;
  } = {},
): MemoryRevocationStore {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const versions = new Map<string, number>(Object.entries(opts.initial?.versions ?? {}));
  const denied = new Map<string, number>(Object.entries(opts.initial?.denied ?? {}));

  const prune = () => {
    const t = now();
    for (const [k, exp] of denied) if (exp <= t) denied.delete(k);
  };
  const snapshot = (): RevocationSnapshot => {
    prune();
    return { versions: Object.fromEntries(versions), denied: Object.fromEntries(denied) };
  };
  const changed = () => opts.onChange?.(snapshot());

  return {
    async subjectVersion(sub) {
      return versions.get(sub) ?? 0;
    },
    async bumpSubjectVersion(sub) {
      const v = (versions.get(sub) ?? 0) + 1;
      versions.set(sub, v);
      changed();
      return v;
    },
    async isRevoked(jti) {
      const exp = denied.get(jti);
      return exp !== undefined && exp > now();
    },
    async revoke(jti, expiresAt) {
      if (!jti) return;
      denied.set(jti, expiresAt);
      changed();
    },
    async consume(nonce, expiresAt) {
      const exp = denied.get(nonce);
      if (exp !== undefined && exp > now()) return false;
      denied.set(nonce, expiresAt);
      changed();
      return true;
    },
    snapshot,
  };
}

export type SessionVerdict =
  | { ok: true }
  | { ok: false; reason: 'no-subject' | 'expired' | 'too-old' | 'revoked' | 'signed-out-everywhere' };

/**
 * Decide whether already signature-verified claims still describe a live
 * session under `policy` and the revocation `store`.
 */
export async function checkSession(
  claims: SessionClaims,
  ctx: { store: SessionRevocationStore; policy: SessionPolicy; now?: number },
): Promise<SessionVerdict> {
  const now = ctx.now ?? Math.floor(Date.now() / 1000);
  if (!claims.sub) return { ok: false, reason: 'no-subject' };
  if (typeof claims.exp === 'number' && claims.exp <= now) return { ok: false, reason: 'expired' };
  const authTime = sessionAuthTime(claims, now);
  if (ctx.policy.absoluteTtlS > 0 && authTime + ctx.policy.absoluteTtlS <= now) {
    return { ok: false, reason: 'too-old' };
  }
  if (claims.jti && (await ctx.store.isRevoked(claims.jti))) return { ok: false, reason: 'revoked' };
  const current = await ctx.store.subjectVersion(claims.sub);
  if ((claims.sv ?? 0) < current) return { ok: false, reason: 'signed-out-everywhere' };
  return { ok: true };
}

/** When the user last authenticated: `auth_time`, else `iat`, else now. */
export function sessionAuthTime(claims: SessionClaims, now = Math.floor(Date.now() / 1000)): number {
  if (typeof claims.auth_time === 'number') return claims.auth_time;
  if (typeof claims.iat === 'number') return claims.iat;
  return now;
}

/**
 * Expiry (unix s) for a token minted/renewed at `now` for a user who
 * authenticated at `authTime`: the idle window, clipped by the absolute cap.
 */
export function sessionExpiry(policy: SessionPolicy, authTime: number, now = Math.floor(Date.now() / 1000)): number {
  const idle = now + Math.max(60, policy.idleTtlS);
  return policy.absoluteTtlS > 0 ? Math.min(idle, authTime + policy.absoluteTtlS) : idle;
}

/** Fresh random token id (128-bit, hex). */
export function newSessionId(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
