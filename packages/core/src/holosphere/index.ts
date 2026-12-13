/**
 * `@holons/core/holosphere` — unified entry point for HoloSphere I/O.
 *
 * Both `apps/web` and `packages/telegram-ui` build their HoloSphere instances
 * and identity-aware writes through this module so all UIs run the same
 * factory + permission logic.
 */

// The instance type, so an app that depends on `@holons/core` alone never has
// to import the data layer by name.
export type { HoloSphere } from 'holosphere';
export {
  APPEND_LENSES,
  createHoloSphere,
  type CreateHoloSphereOptions,
  type HoloSphereStoreOptions,
  type HoloSphereNostrOptions,
} from './factory.js';
export {
  CAPABILITIES,
  GUARDED_LENSES,
  GUARDED_SETTINGS_FIELDS,
  HOLON_OWNED_GLOBAL_TABLES,
  ROLES,
  WIRE_ROLES,
  isRole,
  may,
  maySeat,
  requiredRole,
  roleAtLeast,
  strongerRole,
  whyNot,
  wireRole,
  type Capability,
  type CapabilityOptions,
  type RbacRole,
} from './capabilities.js';
export {
  authoritySettled,
  caughtUp,
  createReadAuthority,
  resolveHolonAuthority,
  roleOfSync,
  writeAcceptance,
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
  resolveEnvironment,
  defaultNamespace,
  assertNamespaceAllowed,
  PRODUCTION_NAMESPACE,
  DEFAULT_NAMESPACE,
  type HolonsEnvironment,
  type EnvLike,
} from './env.js';
export {
  writeWithIdentity,
  createHolonWriter,
  type WriteWithIdentityOptions,
  type WriteDeniedInfo,
  type HolonWriter,
} from './write.js';
export {
  DEFAULT_RELAYS,
  isRelayUrl,
  parseRelayList,
  resolveRelays,
  resolveEnforce,
  type ResolveRelaysOptions,
} from './relays.js';
export {
  MAX_EVENT_BYTES,
  EVENT_ENVELOPE_OVERHEAD,
  EventTooLargeError,
  assertEventSize,
  assertRecordFitsEvent,
  jsonByteSize,
} from './eventGuard.js';
export { canWriteToHolon, resolveActingAs, type ActingAsResolver } from './identity.js';
export {
  createIdentityContext,
  signerFromSecretKey,
  remoteSignerFromSecretKey,
  remoteSignerFromBunker,
  remoteSignerFromNostrConnect,
  signWith,
  type AnySigner,
  type IdentityContext,
  type NostrSigner,
  type SignableTemplate,
  type RemoteSigner,
  type BunkerClientLike,
  type BunkerConnectOptions,
  type NostrConnectOptions,
  type NostrConnectSession,
} from './signers.js';
export {
  sourceHolonId,
  sourceRef,
  questWriteTarget,
  deleteRef,
  recordKey,
  type DeleteRef,
} from './provenance.js';
export {
  HOLONS_REGISTRY_TABLE,
  attachRegistry,
  buildRegistryEntry,
  hasRegistry,
  holonTypeOf,
  isRegistrableHolon,
  registerHolon,
  registryEntryFromSettings,
  searchHolons,
  searchRegistry,
  type HolonRegistryEntry,
  type HolonSearchHit,
  type RegisterHolonInput,
  type RegistryHost,
} from './registry.js';
