/**
 * `@holons/core/holosphere` — unified entry point for HoloSphere I/O.
 *
 * Both `apps/web` and `packages/telegram-ui` build their HoloSphere instances
 * and identity-aware writes through this module so all UIs run the same
 * factory + permission logic.
 */

export {
  APPEND_LENSES,
  createHoloSphere,
  type CreateHoloSphereOptions,
  type HoloSphereStoreOptions,
  type HoloSphereNostrOptions,
} from './factory.js';
export {
  createReadAuthority,
  resolveHolonAuthority,
  writeAcceptance,
  isHolonAdmin,
  holonRole,
  type HolonRole,
  type WriteAcceptance,
  type WriteStanding,
  type AuthorityPredicate,
  type HolonAuthority,
  type ReadAuthority,
  type ReadAuthorityOptions,
  namesHolon,
  sourceHolonOf,
  type VouchContext,
} from './authority.js';
export {
  writeWithIdentity,
  createHolonWriter,
  type WriteWithIdentityOptions,
  type WriteDeniedInfo,
  type HolonWriter,
} from './write.js';
export {
  DEFAULT_RELAYS,
  parseRelayList,
  resolveRelays,
  resolveEnforce,
} from './relays.js';
export { canWriteToHolon, resolveActingAs, type ActingAsResolver } from './identity.js';
export {
  createIdentityContext,
  signerFromSecretKey,
  type IdentityContext,
  type NostrSigner,
  type SignableTemplate,
} from './signers.js';
export { sourceHolonId, sourceRef, deleteRef, recordKey, type DeleteRef } from './provenance.js';
export {
  HOLONS_REGISTRY_TABLE,
  buildRegistryEntry,
  holonsRegisteredBy,
  registerHolon,
  registeredNames,
  searchHolons,
  searchRegistry,
  type HolonRegistryEntry,
  type HolonSearchHit,
  type RegisterHolonInput,
  type RegistryAuthorHost,
  type RegistryReadHost,
} from './registry.js';
