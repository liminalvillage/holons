/**
 * `@holons/core/holosphere` — unified entry point for HoloSphere I/O.
 *
 * Both `apps/web` and `packages/telegram-ui` build their HoloSphere instances
 * and identity-aware writes through this module so all UIs run the same
 * factory + permission logic.
 */

export { createHoloSphere, type CreateHoloSphereOptions } from './factory.js';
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
  enableRelayBackup,
  parseRelayBackupMode,
  parseRelayList,
  type RelayBackupMode,
  type RelayBackupOptions,
} from './relayBackup.js';
export { canWriteToHolon, resolveActingAs, type ActingAsResolver } from './identity.js';
export { sourceHolonId, sourceRef, recordKey } from './provenance.js';
export {
  HOLONS_REGISTRY_TABLE,
  buildRegistryEntry,
  registerHolon,
  type HolonRegistryEntry,
  type RegisterHolonInput,
} from './registry.js';
