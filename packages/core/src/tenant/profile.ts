// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The tenant profile: which edition a deployment runs and what that means on
// the wire. One pure resolver over a plain env record plus an optional
// tenant config object — no `process.env`, no filesystem — so every surface
// (browser, Node, edge) resolves the same profile from what it was handed.
//
//   community (default)  the shared community relays, plaintext unless a
//                        holon locks a lens, federation / scalespace /
//                        standard-kind projections as each holon configures
//                        them. Exactly the behaviour before tenants existed.
//   org                  the tenant's OWN relay (no fall-back to the public
//                        network), NIP-42 AUTH to it, every privatizable lens
//                        sealed by default (a write that cannot be sealed is
//                        refused), and every public fan-out — federation,
//                        H3 scalespace, standard-kind projections — OFF until
//                        an admin enables it in the tenant config.
//
// See docs/business/tenant-isolation.md for the threat model.

import { parseRelayList, resolveRelays } from '../holosphere/relays.js';

/** The deployment editions. */
export type Edition = 'community' | 'org';

export const EDITIONS: readonly Edition[] = Object.freeze(['community', 'org']);

/** The public fan-outs a tenant can enable (each off by default in `org`). */
export type PublicationChannel = 'federation' | 'h3' | 'projections';

export const PUBLICATION_CHANNELS: readonly PublicationChannel[] = Object.freeze(['federation', 'h3', 'projections']);

/** Which public fan-outs are on. */
export interface TenantPublication {
  /** Links between holons and the fan-out to partner holons. */
  federation: boolean;
  /** Scalespace: parent-hexagon climbs and home-hex mirrors. */
  h3: boolean;
  /** Standard Nostr kinds (0, 31923, 30402…) mirrored from records, and their reverse sync. */
  projections: boolean;
}

/** A resolved tenant profile — what `createHoloSphere({ tenant })` applies. */
export interface TenantProfile {
  edition: Edition;
  /** A short tenant slug (`acme`), or null for the community deployment. */
  id: string | null;
  /** The relay set — the tenant's own for `org`. */
  relays: string[];
  /** NIP-42: authenticate to every relay (`true`), to these URLs, or to none (`false`). */
  relayAuth: boolean | string[];
  /** Refuse any privatizable write that cannot be sealed. */
  sealByDefault: boolean;
  publication: TenantPublication;
}

/**
 * A tenant config object (e.g. a JSON file the operator keeps next to the
 * deployment). Every field is optional; the env overlays it.
 */
export interface TenantConfig {
  edition?: Edition | string;
  id?: string | null;
  relays?: string | readonly string[];
  relayAuth?: boolean | string | readonly string[];
  /** Channels an admin enabled (org) — or a full on/off map. */
  publish?: readonly (PublicationChannel | string)[] | Partial<TenantPublication>;
}

/** The env keys the resolver reads (each also with the `VITE_` prefix in a browser build). */
export const TENANT_ENV_KEYS = Object.freeze({
  edition: 'HOLONS_EDITION',
  id: 'HOLONS_TENANT',
  relays: 'HOLOSPHERE_RELAYS',
  relayAuth: 'HOLOSPHERE_RELAY_AUTH',
  publish: 'HOLONS_PUBLISH',
  config: 'HOLONS_TENANT_CONFIG',
});

export interface ResolveTenantInput {
  /** A plain env record (`process.env`, `import.meta.env`, a test object). */
  env?: Record<string, string | boolean | undefined | null>;
  /** The tenant config object; `HOLONS_TENANT_CONFIG` (JSON) in the env is read when absent. */
  config?: TenantConfig | null;
  /** Key prefix, e.g. `'VITE_'` for a Vite client build. */
  prefix?: string;
}

/** The community profile: what every deployment was before tenants. */
export const COMMUNITY_PUBLICATION: Readonly<TenantPublication> = Object.freeze({ federation: true, h3: true, projections: true });
/** An organisation tenant's starting point: nothing public. */
export const ORG_PUBLICATION: Readonly<TenantPublication> = Object.freeze({ federation: false, h3: false, projections: false });

const TENANT_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

function parseEdition(raw: unknown): Edition {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v || v === 'community') return 'community';
  if (v === 'org' || v === 'organisation' || v === 'organization' || v === 'business') return 'org';
  throw new Error(`tenant: unknown edition '${String(raw)}' (expected ${EDITIONS.join(' | ')})`);
}

function parseRelayAuth(raw: unknown, edition: Edition): boolean | string[] {
  if (raw === undefined || raw === null || raw === '') return edition === 'org';
  if (typeof raw === 'boolean') return raw;
  if (Array.isArray(raw)) return raw.map((r) => String(r).trim()).filter(Boolean);
  const v = String(raw).trim();
  const low = v.toLowerCase();
  if (['all', 'true', 'on', 'yes', '1'].includes(low)) return true;
  if (['none', 'false', 'off', 'no', '0'].includes(low)) return false;
  return parseRelayList(v);
}

function parsePublish(raw: unknown, base: TenantPublication): TenantPublication {
  if (raw === undefined || raw === null || raw === '') return { ...base };
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const out = { ...base };
    for (const ch of PUBLICATION_CHANNELS) {
      const v = (raw as Partial<TenantPublication>)[ch];
      if (typeof v === 'boolean') out[ch] = v;
    }
    return out;
  }
  const list = Array.isArray(raw) ? raw.map(String) : String(raw).split(',');
  const names = list.map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (names.includes('none')) return { federation: false, h3: false, projections: false };
  if (names.includes('all')) return { federation: true, h3: true, projections: true };
  const unknown = names.filter((n) => !(PUBLICATION_CHANNELS as readonly string[]).includes(n));
  if (unknown.length) throw new Error(`tenant: unknown publication channel(s) ${unknown.join(', ')} (expected ${PUBLICATION_CHANNELS.join(', ')})`);
  // A list ENABLES channels on top of the edition's base (org: nothing).
  const out = { ...base };
  for (const n of names) out[n as PublicationChannel] = true;
  return out;
}

function envValue(env: ResolveTenantInput['env'], prefix: string, key: string): string | boolean | undefined {
  if (!env) return undefined;
  const v = env[`${prefix}${key}`];
  return v === null ? undefined : v;
}

function parseConfigJson(raw: unknown): TenantConfig | null {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') return null;
  try {
    const parsed = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as TenantConfig;
  } catch (e) {
    throw new Error(`tenant: ${TENANT_ENV_KEYS.config} is not a JSON object (${(e as Error).message})`);
  }
}

/**
 * Resolve the tenant profile. The env overlays the config object key by key
 * (twelve-factor: the deployment's env has the last word); with neither, the
 * community profile — unchanged behaviour. Throws on a misconfigured org
 * tenant (no relay of its own, a malformed value) rather than starting on
 * the public network.
 */
export function resolveTenant(input: ResolveTenantInput = {}): TenantProfile {
  const prefix = input.prefix ?? '';
  const env = input.env ?? {};
  const config: TenantConfig = input.config ?? parseConfigJson(envValue(env, prefix, TENANT_ENV_KEYS.config)) ?? {};
  const pick = (key: keyof typeof TENANT_ENV_KEYS, fromConfig: unknown): unknown => {
    const v = envValue(env, prefix, TENANT_ENV_KEYS[key]);
    return v !== undefined && v !== '' ? v : fromConfig;
  };

  const edition = parseEdition(pick('edition', config.edition));
  const rawId = pick('id', config.id);
  const id = rawId === undefined || rawId === null || rawId === '' ? null : String(rawId).trim().toLowerCase();
  if (id !== null && !TENANT_ID.test(id)) throw new Error(`tenant: id '${String(rawId)}' must be a slug (a-z, 0-9, -)`);
  if (edition === 'org' && !id) throw new Error(`tenant: an organisation tenant needs an id (${TENANT_ENV_KEYS.id})`);

  const rawRelays = pick('relays', config.relays) as string | readonly string[] | undefined;
  const relays = resolveRelays(rawRelays ?? null, { edition });
  const relayAuth = parseRelayAuth(pick('relayAuth', config.relayAuth), edition);
  const publication = parsePublish(pick('publish', config.publish), edition === 'org' ? ORG_PUBLICATION : COMMUNITY_PUBLICATION);

  return { edition, id, relays, relayAuth, sealByDefault: edition === 'org', publication };
}

/** The community profile with the default relays — what an unconfigured deployment runs. */
export function communityTenant(): TenantProfile {
  return resolveTenant({});
}
