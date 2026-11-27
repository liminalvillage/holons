// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/tenant
 *
 * The deployment edition as a profile: `community` (default — unchanged
 * behaviour) or `org` (an organisation's own relay with NIP-42 AUTH, every
 * lens sealed by default, every public fan-out off until an admin enables
 * it). Resolve once from the env with `resolveTenant`, hand it to
 * `createHoloSphere({ tenant })`, and ask the instance later with
 * `tenantOf` / `publicationAllowed`.
 *
 * `relayMode` picks the org tier: `private` (own members-only relay, the
 * default) or `shared` (the community relays, every record content-sealed;
 * metadata stays visible — see `sharedTierDisclosure`).
 *
 * See docs/business/tenant-isolation.md.
 */

export {
  COMMUNITY_PUBLICATION,
  EDITIONS,
  ORG_PUBLICATION,
  PUBLICATION_CHANNELS,
  RELAY_MODES,
  TENANT_ENV_KEYS,
  communityTenant,
  parseRelayMode,
  resolveTenant,
  type Edition,
  type RelayMode,
  type PublicationChannel,
  type ResolveTenantInput,
  type TenantConfig,
  type TenantProfile,
  type TenantPublication,
} from './profile.js';
export { sharedTierDisclosure, tenantPublicInfo, type TenantPublicInfo, type TierDisclosure } from './disclosure.js';
export {
  GENESIS_AUTHORITIES_ENV_KEY,
  assertPublicationAllowed,
  isOrgEdition,
  isSharedTenant,
  isSharedTier,
  parseGenesisAuthorities,
  publicationAllowed,
  tenantFactoryOptions,
  tenantHoloSphereConfig,
  tenantOf,
  type TenantFactoryOptions,
  type TenantHoloSphereConfig,
} from './policy.js';
