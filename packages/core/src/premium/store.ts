// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * AI premium on the relays: grants are entries of the `premium_grants` log
 * in the registry holon, signed by the billing key. Writing needs that key
 * (every server holding the custody derives it: `ServiceKeyName` 'billing');
 * reading needs only its pubkey.
 *
 * `createPremiumChecker` is what a chat surface asks before an AI turn: one
 * log read per minute, shared by every group the process serves.
 */

import type { HoloSphere } from 'holosphere';
import { logTemplate } from '../protocol/events.js';
import type { NostrSigner } from '../holosphere/signers.js';
import {
  DAY_MS,
  PREMIUM_LENS,
  PREMIUM_PERIOD_DAYS,
  PREMIUM_REGISTRY,
  aiAllowed,
  foldPremium,
  nextPeriod,
  premiumStatus,
  type PremiumEntry,
  type PremiumGrant,
  type PremiumMode,
  type PremiumRevoke,
  type PremiumSource,
  type PremiumStatus,
} from './grants.js';

interface LogHost {
  getLog(holon: string, lens: string, options?: { authors?: string[] }): Promise<PremiumEntry[]>;
  appendSigned(event: unknown): Promise<{ applied: boolean; reason?: string }>;
  config?: { appName?: string };
  appName?: string;
}

function appNameOf(hs: HoloSphere, fallback?: string): string {
  const h = hs as unknown as LogHost;
  return fallback ?? h.config?.appName ?? h.appName ?? 'Holons';
}

/** Every counting grant, per holon (`authorities` = the billing pubkeys). */
export async function readPremiumGrants(
  hs: HoloSphere,
  authorities: readonly string[]
): Promise<Map<string, Array<PremiumGrant & { revokedAt?: number }>>> {
  if (!authorities.length) return new Map();
  const entries = await (hs as unknown as LogHost).getLog(PREMIUM_REGISTRY, PREMIUM_LENS, {
    authors: authorities.map((a) => a.toLowerCase()),
  });
  return foldPremium(entries, authorities);
}

/** One holon's premium now. */
export async function readPremium(
  hs: HoloSphere,
  holon: string,
  authorities: readonly string[],
  now: number = Date.now()
): Promise<PremiumStatus> {
  const all = await readPremiumGrants(hs, authorities);
  return premiumStatus(String(holon), all.get(String(holon)) ?? [], now);
}

export interface WritePremiumOptions {
  /** The billing key. */
  signer: NostrSigner;
  appName?: string;
}

async function append(hs: HoloSphere, record: PremiumGrant | PremiumRevoke, opts: WritePremiumOptions): Promise<void> {
  const template = logTemplate({
    holon: PREMIUM_REGISTRY,
    lens: PREMIUM_LENS,
    item: record as unknown as Record<string, unknown>,
    appName: appNameOf(hs, opts.appName),
  });
  const event = opts.signer.sign(template as never);
  await (hs as unknown as LogHost).appendSigned(event);
}

/** Record a grant as given (a provider that states its own period: Stripe, Stars subscriptions). */
export async function writePremiumGrant(
  hs: HoloSphere,
  grant: Omit<PremiumGrant, 't'>,
  opts: WritePremiumOptions
): Promise<PremiumGrant> {
  const record: PremiumGrant = { t: 'grant', ...grant, holon: String(grant.holon) };
  await append(hs, record, opts);
  return record;
}

export interface GrantDaysInput {
  holon: string;
  source: PremiumSource;
  ref: string;
  /** Default one period (30 days); null = no end (comps, grandfathering). */
  days?: number | null;
  /**
   * The provider's own period end (ms): a Stars or Stripe subscription says
   * when the paid period ends. Wins over `days`; the grant runs from now.
   */
  until?: number;
  by?: string;
  amount?: number;
  currency?: string;
  recurring?: boolean;
  note?: string;
  now?: number;
}

/**
 * Grant `days` of premium, starting when the current coverage ends (paying
 * early never loses days). Idempotent per `(source, ref)`: a payment already
 * recorded is not recorded again, and the existing grant is returned.
 */
export async function grantPremiumDays(
  hs: HoloSphere,
  input: GrantDaysInput,
  opts: WritePremiumOptions & { authorities?: readonly string[] }
): Promise<{ grant: PremiumGrant; duplicate: boolean }> {
  const now = input.now ?? Date.now();
  const holon = String(input.holon);
  const authorities = opts.authorities ?? [opts.signer.pubkey];
  const all = await readPremiumGrants(hs, authorities);
  const existing = (all.get(holon) ?? []).find((g) => g.source === input.source && g.ref === input.ref);
  if (existing) return { grant: existing, duplicate: true };
  const status = premiumStatus(holon, all.get(holon) ?? [], now);
  const days = input.days === undefined ? PREMIUM_PERIOD_DAYS : input.days;
  const period =
    typeof input.until === 'number' && input.until > now
      ? { from: now, until: input.until }
      : days === null
        ? { from: now, until: null }
        : nextPeriod(status, days, now);
  const grant = await writePremiumGrant(
    hs,
    {
      holon,
      source: input.source,
      ref: input.ref,
      ...period,
      ...(input.by ? { by: input.by } : {}),
      ...(input.amount !== undefined ? { amount: input.amount } : {}),
      ...(input.currency ? { currency: input.currency } : {}),
      ...(input.recurring ? { recurring: true } : {}),
      ...(input.note ? { note: input.note } : {}),
    },
    opts
  );
  return { grant, duplicate: false };
}

/**
 * End a holon's premium now: every grant that still covers it (or starts
 * later) is revoked. Paid grants are revoked too — an operator's refund.
 */
export async function revokePremium(
  hs: HoloSphere,
  holon: string,
  opts: WritePremiumOptions & { authorities?: readonly string[]; by?: string; note?: string; now?: number }
): Promise<number> {
  const now = opts.now ?? Date.now();
  const authorities = opts.authorities ?? [opts.signer.pubkey];
  const grants = (await readPremiumGrants(hs, authorities)).get(String(holon)) ?? [];
  let n = 0;
  for (const g of grants) {
    const end = g.revokedAt ?? g.until;
    if (end !== null && end <= now) continue;
    await append(
      hs,
      {
        t: 'revoke',
        holon: String(holon),
        source: g.source,
        ref: g.ref,
        at: now,
        ...(opts.by ? { by: opts.by } : {}),
        ...(opts.note ? { note: opts.note } : {}),
      },
      opts
    );
    n++;
  }
  return n;
}

export interface PremiumChecker {
  readonly mode: PremiumMode;
  /** May the assistant answer plain language in `holon`? */
  allowed(holon: string): Promise<boolean>;
  status(holon: string): Promise<PremiumStatus>;
  /** Drop the cache (after a payment this process recorded). */
  invalidate(): void;
}

/**
 * The gate a chat surface asks before every AI turn. With `mode` 'off' it
 * always answers yes without reading. A read that fails keeps the last good
 * answer (or refuses, when there is none: no free AI because a relay is down).
 */
export function createPremiumChecker(
  hs: HoloSphere,
  options: { mode: PremiumMode; authorities: readonly string[]; ttlMs?: number; now?: () => number }
): PremiumChecker {
  const ttl = options.ttlMs ?? 60_000;
  const clock = options.now ?? Date.now;
  let cache: { at: number; grants: Map<string, Array<PremiumGrant & { revokedAt?: number }>> } | null = null;
  let inflight: Promise<Map<string, Array<PremiumGrant & { revokedAt?: number }>>> | null = null;
  const grants = async () => {
    if (cache && clock() - cache.at < ttl) return cache.grants;
    inflight ??= readPremiumGrants(hs, options.authorities)
      .then((g) => {
        cache = { at: clock(), grants: g };
        return g;
      })
      .catch((err) => {
        if (cache) return cache.grants;
        throw err;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };
  const status = async (holon: string) => premiumStatus(String(holon), (await grants()).get(String(holon)) ?? [], clock());
  return {
    mode: options.mode,
    async allowed(holon) {
      if (options.mode === 'off') return true;
      try {
        return aiAllowed(options.mode, await status(holon));
      } catch {
        return false;
      }
    },
    status,
    invalidate() {
      cache = null;
    },
  };
}

/** Days left, rounded up (for "premium until …, 12 days left"). */
export function daysLeft(status: PremiumStatus, now: number = Date.now()): number | null {
  if (!status.active || status.until === null || status.until === undefined) return null;
  return Math.max(0, Math.ceil((status.until - now) / DAY_MS));
}
