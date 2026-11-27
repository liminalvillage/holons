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
 * See docs/business/tenant-isolation.md.
 */

export {
  COMMUNITY_PUBLICATION,
  EDITIONS,
  ORG_PUBLICATION,
  PUBLICATION_CHANNELS,
  TENANT_ENV_KEYS,
  communityTenant,
  resolveTenant,
  type Edition,
  type PublicationChannel,
  type ResolveTenantInput,
  type TenantConfig,
  type TenantProfile,
  type TenantPublication,
} from './profile.js';
export {
  GENESIS_AUTHORITIES_ENV_KEY,
  assertPublicationAllowed,
  isOrgEdition,
  parseGenesisAuthorities,
  publicationAllowed,
  tenantFactoryOptions,
  tenantHoloSphereConfig,
  tenantOf,
  type TenantFactoryOptions,
  type TenantHoloSphereConfig,
} from './policy.js';
