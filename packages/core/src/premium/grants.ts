// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * AI premium: the pure rule. A holon has premium while some grant covers
 * now; with premium, its members may talk to the Holons assistant in plain
 * words on every chat surface (Telegram, WhatsApp, Signal). Commands stay
 * free for everyone.
 *
 * A grant is one entry of an append-only log, signed by the deployment's
 * billing key (`ServiceKeyName` 'billing'): a payment (Telegram Stars,
 * Stripe), an operator's comp, or the grandfathering of a holon that had the
 * assistant before premium existed. Entries signed by any other key do not
 * count, so an ambassador cannot grant their own holon premium.
 *
 * The fold is per holon and idempotent per payment: a provider that delivers
 * the same payment twice (a webhook retry, a re-sent Telegram update) names
 * the same `(source, ref)`, and only its first entry counts. A revocation
 * names the grant (`source`, `ref`) it cancels.
 */

/** The append-only lens grants are written to. */
export const PREMIUM_LENS = 'premium_grants';

/**
 * The holon the grant log lives in: one registry for the deployment, so a
 * holon's own authority rules (who may write in it) never hide a grant, and
 * operators can list every premium holon in one read.
 */
export const PREMIUM_REGISTRY = 'holons-premium';

/** One subscription period. */
export const PREMIUM_PERIOD_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;

export type PremiumSource = 'stars' | 'stripe' | 'comp' | 'grandfather';
export const PREMIUM_SOURCES: readonly PremiumSource[] = ['stars', 'stripe', 'comp', 'grandfather'];

/** A grant: premium for `holon` from `from` until `until` (ms; null = no end). */
export interface PremiumGrant {
  t: 'grant';
  holon: string;
  source: PremiumSource;
  /** The provider's payment id (Stars charge id, Stripe invoice id) or an operator note id. */
  ref: string;
  from: number;
  until: number | null;
  /** Who paid or granted, as the surface knows them (never a phone number). */
  by?: string;
  /** Amount and unit paid, for the operator's view ("500 XTR", "9.00 eur"). */
  amount?: number;
  currency?: string;
  /** The provider renews it (a Stars or Stripe subscription). */
  recurring?: boolean;
  note?: string;
}

/** Cancels the grant `(source, ref)` from `at` on (ms). */
export interface PremiumRevoke {
  t: 'revoke';
  holon: string;
  source: PremiumSource;
  ref: string;
  at: number;
  by?: string;
  note?: string;
}

export type PremiumRecord = PremiumGrant | PremiumRevoke;

/** A log entry as the fold reads it. */
export interface PremiumEntry {
  pubkey: string;
  created_at: number;
  item: unknown;
}

export interface PremiumStatus {
  holon: string;
  active: boolean;
  /** When the current coverage ends (ms); null = no end; absent when not active. */
  until?: number | null;
  /** The source of the grant that reaches furthest (what the UI names). */
  source?: PremiumSource;
  recurring?: boolean;
  /** Every counting grant of the holon, revoked ones marked, oldest first. */
  grants: Array<PremiumGrant & { revokedAt?: number }>;
}

const SOURCE_SET = new Set<string>(PREMIUM_SOURCES);

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** A well-formed grant or revocation, or null. */
export function parsePremiumRecord(raw: unknown): PremiumRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const holon = str(r.holon);
  const source = str(r.source);
  const ref = str(r.ref);
  if (!holon || !ref || !SOURCE_SET.has(source)) return null;
  if (r.t === 'grant') {
    const from = num(r.from);
    const until = r.until === null ? null : num(r.until);
    if (from === null || until === undefined) return null;
    if (until !== null && until <= from) return null;
    const g: PremiumGrant = { t: 'grant', holon, source: source as PremiumSource, ref, from, until };
    if (str(r.by)) g.by = str(r.by);
    if (num(r.amount) !== null) g.amount = num(r.amount)!;
    if (str(r.currency)) g.currency = str(r.currency).toLowerCase();
    if (r.recurring === true) g.recurring = true;
    if (str(r.note)) g.note = str(r.note);
    return g;
  }
  if (r.t === 'revoke') {
    const at = num(r.at);
    if (at === null) return null;
    const v: PremiumRevoke = { t: 'revoke', holon, source: source as PremiumSource, ref, at };
    if (str(r.by)) v.by = str(r.by);
    if (str(r.note)) v.note = str(r.note);
    return v;
  }
  return null;
}

const keyOf = (r: { source: string; ref: string }) => `${r.source}\u0000${r.ref}`;

/**
 * Fold the log into every holon's grants: only entries signed by one of
 * `authorities` count; the first grant per `(holon, source, ref)` wins; a
 * revocation cuts its grant short (never lengthens it).
 */
export function foldPremium(
  entries: readonly PremiumEntry[],
  authorities: Iterable<string>
): Map<string, Array<PremiumGrant & { revokedAt?: number }>> {
  const trusted = new Set([...authorities].map((a) => String(a).toLowerCase()));
  const sorted = [...entries].sort((a, b) => a.created_at - b.created_at);
  const grants = new Map<string, Map<string, PremiumGrant & { revokedAt?: number }>>();
  const revokes: PremiumRevoke[] = [];
  for (const e of sorted) {
    if (!trusted.has(String(e.pubkey).toLowerCase())) continue;
    const rec = parsePremiumRecord(e.item);
    if (!rec) continue;
    if (rec.t === 'revoke') {
      revokes.push(rec);
      continue;
    }
    let byKey = grants.get(rec.holon);
    if (!byKey) grants.set(rec.holon, (byKey = new Map()));
    if (!byKey.has(keyOf(rec))) byKey.set(keyOf(rec), { ...rec });
  }
  for (const v of revokes) {
    const g = grants.get(v.holon)?.get(keyOf(v));
    if (!g) continue;
    if (g.revokedAt === undefined || v.at < g.revokedAt) g.revokedAt = v.at;
  }
  const out = new Map<string, Array<PremiumGrant & { revokedAt?: number }>>();
  for (const [holon, byKey] of grants) out.set(holon, [...byKey.values()].sort((a, b) => a.from - b.from));
  return out;
}

/** When a grant actually ends: its `until`, or earlier when revoked. */
export function grantEnd(g: PremiumGrant & { revokedAt?: number }): number | null {
  if (g.revokedAt === undefined) return g.until;
  return g.until === null ? g.revokedAt : Math.min(g.until, g.revokedAt);
}

/** Does the grant cover `now`? */
export function grantCovers(g: PremiumGrant & { revokedAt?: number }, now: number): boolean {
  const end = grantEnd(g);
  return g.from <= now && (end === null || now < end);
}

/** A holon's premium at `now`, from its folded grants. */
export function premiumStatus(
  holon: string,
  grants: ReadonlyArray<PremiumGrant & { revokedAt?: number }>,
  now: number
): PremiumStatus {
  const list = [...grants];
  const covering = list.filter((g) => grantCovers(g, now));
  if (!covering.length) return { holon, active: false, grants: list };
  // Back-to-back periods count as one stretch: a renewal that starts when the
  // last one ends extends "until".
  let best = covering.reduce((a, b) => {
    const ea = grantEnd(a);
    const eb = grantEnd(b);
    if (ea === null) return a;
    if (eb === null) return b;
    return eb > ea ? b : a;
  });
  let until = grantEnd(best);
  for (let moved = true; moved && until !== null; ) {
    moved = false;
    for (const g of list) {
      const end = grantEnd(g);
      if (g.from <= until! && (end === null || end > until!)) {
        best = g;
        until = end;
        moved = true;
        if (until === null) break;
      }
    }
  }
  return {
    holon,
    active: true,
    until,
    source: best.source,
    ...(list.some((g) => g.recurring && grantCovers(g, now)) ? { recurring: true } : {}),
    grants: list,
  };
}

/**
 * The period a new payment of `days` buys: it starts when the current
 * coverage ends (or now), so paying early never loses days.
 */
export function nextPeriod(status: PremiumStatus | null, days: number, now: number): { from: number; until: number } {
  const end = status?.active && typeof status.until === 'number' ? Math.max(now, status.until) : now;
  return { from: end, until: end + Math.max(1, days) * DAY_MS };
}

/**
 * Whether the assistant answers plain language in `holon`. `mode` is the
 * deployment switch (`AI_PREMIUM`): 'off' lets every holon in, as before
 * premium existed; 'required' asks for premium.
 */
export function aiAllowed(mode: PremiumMode, status: Pick<PremiumStatus, 'active'> | null): boolean {
  return mode === 'off' || Boolean(status?.active);
}

export type PremiumMode = 'off' | 'required';

/** `AI_PREMIUM`: 'required' (also on/true/1/yes) or 'off' (the default, and anything else). */
export function premiumMode(raw: string | undefined | null): PremiumMode {
  return ['required', 'on', 'true', '1', 'yes'].includes(String(raw ?? '').trim().toLowerCase()) ? 'required' : 'off';
}
