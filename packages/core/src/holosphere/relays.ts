// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The relay set every Holons surface talks to. The relays are the wire: a
// HoloSphere instance publishes every write to them as a signed Nostr event
// and rebuilds its local store from them. Each UI resolves its own env (the
// factory deliberately never reads `process.env`), then hands the raw value
// here so the parsing and the per-edition default live in one place.
//
// The default depends on the edition (see `@holons/core/tenant`): a
// community deployment falls back to the shared public relays; an
// organisation tenant has NO default — it must name its own relay, and a
// missing value is an error rather than a silent fall-back onto the public
// network.

/** The shared community relays — the default of a community deployment. */
export const DEFAULT_RELAYS: readonly string[] = Object.freeze([
  'wss://relay.holons.io',
  'wss://relay.commonshub.dev',
]);

/** Which deployment a relay set is resolved for. */
export interface ResolveRelaysOptions {
  /** `'org'` has no default relay set (default `'community'`). */
  edition?: 'community' | 'org';
  /** Fallback for an unset value; overrides the edition's default. */
  defaults?: readonly string[];
}

/** Split a comma-separated relay env value into a clean list. */
export function parseRelayList(raw: string | undefined | null): string[] {
  return String(raw ?? '')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);
}

/** Is this a WebSocket relay URL (`wss://`, or `ws://` for a local relay)? */
export function isRelayUrl(url: string): boolean {
  return /^wss?:\/\/[^\s/]+/i.test(String(url ?? '').trim());
}

/**
 * The relays an app should use: the configured list, or the edition's
 * default when the value is unset or empty — the community relays for a
 * community deployment, an error for an organisation tenant (it never falls
 * back onto the public network, and a value that is not a relay URL throws).
 */
export function resolveRelays(raw: string | undefined | null | readonly string[], opts: ResolveRelaysOptions = {}): string[] {
  const list = Array.isArray(raw) ? raw.map((r) => String(r).trim()).filter(Boolean) : parseRelayList(raw as string | undefined | null);
  if (opts.edition === 'org') {
    const bad = list.filter((r) => !isRelayUrl(r));
    if (bad.length) throw new Error(`relays: not a ws:// or wss:// URL: ${bad.join(', ')}`);
  }
  if (list.length) return list;
  if (opts.defaults) return [...opts.defaults];
  if (opts.edition === 'org') {
    throw new Error('relays: an organisation tenant needs its own relay (HOLOSPHERE_RELAYS) — it never falls back to the community relays');
  }
  return [...DEFAULT_RELAYS];
}

/**
 * Whether reads are enforced (`HOLOSPHERE_ENFORCE` / `VITE_HOLOSPHERE_ENFORCE`):
 * on unless the value says `off`, `false`, `0` or `no`. The kill switch for
 * a deployment that must read the open graph while a holon's authority is
 * still being founded.
 */
export function resolveEnforce(raw: string | boolean | undefined | null): boolean {
  if (typeof raw === 'boolean') return raw;
  return !['off', 'false', '0', 'no'].includes(String(raw ?? '').trim().toLowerCase());
}
