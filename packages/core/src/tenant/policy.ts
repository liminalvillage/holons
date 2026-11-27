// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a tenant profile means for one HoloSphere instance: the config keys
// `createHoloSphere({ tenant })` sets, and the questions core domains ask an
// instance afterwards ("may this holon federate here?"). The instance carries
// its profile on `config.tenant`; an instance built without one is the
// community edition.

import type { HoloSphere } from 'holosphere';
import { parseRelayList, resolveRelays } from '../holosphere/relays.js';
import { communityTenant, resolveTenant, type PublicationChannel, type ResolveTenantInput, type TenantProfile } from './profile.js';

/** The HoloSphere config a tenant profile contributes (merged by the factory). */
export interface TenantHoloSphereConfig {
  relays: string[];
  /** NIP-42 setting for `nostr.auth`. */
  auth: boolean | string[];
  /** `privacy.sealByDefault`. */
  sealByDefault: boolean;
  /** `publication` (holosphere fan-out policy). */
  publication: { federation: boolean; h3: boolean };
  /** NIP-43 relay access; false on the shared tier (no gateway to join). */
  nip43: boolean;
  /** False → the factory drops standard-kind projections and their reverse sync. */
  projections: boolean;
}

/** Is this profile an org tenant on the shared (community) relays? */
export function isSharedTier(tenant: TenantProfile): boolean {
  return tenant.edition === 'org' && tenant.relayMode === 'shared';
}

/** Translate a profile into the HoloSphere config keys it governs. */
export function tenantHoloSphereConfig(tenant: TenantProfile): TenantHoloSphereConfig {
  return {
    relays: [...tenant.relays],
    auth: Array.isArray(tenant.relayAuth) ? [...tenant.relayAuth] : tenant.relayAuth,
    sealByDefault: tenant.sealByDefault,
    publication: { federation: tenant.publication.federation, h3: tenant.publication.h3 },
    projections: tenant.publication.projections,
    nip43: !isSharedTier(tenant),
  };
}

let community: TenantProfile | null = null;

/** The profile an instance runs under (the community profile when none was given). */
export function tenantOf(hs: HoloSphere | null | undefined): TenantProfile {
  const t = (hs as unknown as { config?: { tenant?: TenantProfile } } | null | undefined)?.config?.tenant;
  if (t && typeof t === 'object' && t.edition) return t;
  return (community ??= communityTenant());
}

/** Is this instance an organisation tenant? */
export function isOrgEdition(hs: HoloSphere | null | undefined): boolean {
  return tenantOf(hs).edition === 'org';
}

/** Is a public fan-out channel on for this instance? */
export function publicationAllowed(hs: HoloSphere | null | undefined, channel: PublicationChannel): boolean {
  return tenantOf(hs).publication[channel] !== false;
}

/** Is this instance an org tenant on the shared relays (sealed content, public metadata)? */
export function isSharedTenant(hs: HoloSphere | null | undefined): boolean {
  return isSharedTier(tenantOf(hs));
}

/** Throw when a channel is off — the guard every federating write runs first. */
export function assertPublicationAllowed(hs: HoloSphere | null | undefined, channel: PublicationChannel): void {
  if (!publicationAllowed(hs, channel)) {
    throw new Error(`tenant: ${channel} is off for this organisation — an admin enables it in the tenant config (HOLONS_PUBLISH)`);
  }
}

/** What a surface spreads into `createHoloSphere(...)`: the relays, and the profile when it changes anything. */
export interface TenantFactoryOptions {
  relays: string[];
  /** Omitted for a plain community deployment, so its instance is built exactly as before. */
  tenant?: TenantProfile;
  /** The genesis rule's Telegram authorities (`HOLONS_GENESIS_AUTHORITIES`); omitted when none are named. */
  genesis?: { authorities: string[] };
}

/**
 * The env key naming the keys that found Telegram-born holons (the
 * deployment's bot keys, 64-hex, comma or space separated). Read by every
 * surface through `tenantFactoryOptions`; see holosphere/GENESIS.md.
 */
export const GENESIS_AUTHORITIES_ENV_KEY = 'HOLONS_GENESIS_AUTHORITIES';
const HEX64 = /^[0-9a-f]{64}$/;

/** Parse a list of 64-hex keys; throws on anything else (a typo must not silently open Telegram holons). */
export function parseGenesisAuthorities(raw: unknown): string[] {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') return [];
  const list = (Array.isArray(raw) ? raw.map(String) : String(raw).split(/[\s,]+/)).map((k) => k.trim().toLowerCase()).filter(Boolean);
  const bad = list.filter((k) => !HEX64.test(k));
  if (bad.length) throw new Error(`${GENESIS_AUTHORITIES_ENV_KEY}: not 64-hex public keys: ${bad.join(', ')}`);
  return [...new Set(list)];
}

/**
 * Resolve the deployment's tenant from its env and return the factory
 * options for it — the one call every surface makes instead of resolving
 * relays on its own:
 *
 *   createHoloSphere({ appName, ...tenantFactoryOptions({ env: process.env }), … })
 *
 * `relays` is a surface-specific override (e.g. the kiosk's
 * `VITE_KIOSK_RELAYS`) that wins over the tenant's relay set when non-empty.
 * Throws on a misconfigured organisation tenant (see `resolveTenant`).
 */
export function tenantFactoryOptions(input: ResolveTenantInput & { relays?: string | readonly string[] | null } = {}): TenantFactoryOptions {
  const { relays: override, ...rest } = input;
  let tenant = resolveTenant(rest);
  const own = Array.isArray(override) ? override.map((r) => String(r).trim()).filter(Boolean) : parseRelayList(override as string | null | undefined);
  if (own.length) tenant = { ...tenant, relays: resolveRelays(own, { edition: tenant.edition }) };
  const plain = tenant.edition === 'community' && tenant.relayAuth === false;
  const authorities = parseGenesisAuthorities(rest.env?.[`${rest.prefix ?? ''}${GENESIS_AUTHORITIES_ENV_KEY}`]);
  const genesis = authorities.length ? { genesis: { authorities } } : {};
  return plain ? { relays: tenant.relays, ...genesis } : { relays: tenant.relays, tenant, ...genesis };
}
