// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * `@holons/signer` — the Business edition's key custody: a NIP-46 remote
 * signer holding one envelope-encrypted key per user subject. The browser
 * never receives a user key; it gets a client key the web server asked this
 * service to authorize. See README.md and docs/identity-custody.md.
 */

export { sealSecret, openSecret, rewrap, type SealedSecret } from './envelope.js';
export {
  createMemoryStore,
  createJsonFileStore,
  auditHash,
  verifyAuditChain,
  type SignerStore,
  type SubjectRecord,
  type SubjectStatus,
  type SignInRecord,
  type ClientGrant,
  type AuditEntry,
  type AuditInput,
} from './store.js';
export { DEFAULT_POLICY, kindAllowed, createRateLimiter, type SignerPolicy } from './policy.js';
export {
  createSignerService,
  newBunkerKeyHex,
  type SignerService,
  type SignerServiceOptions,
  type Nip46Request,
  type Nip46Response,
} from './service.js';
export { startBunker, type Bunker, type BunkerOptions } from './bunker.js';
export { createControlHandler, startControlServer, type ControlServerOptions } from './http.js';
export { importDerivedSubjects, parseSubjectList, type ImportReport } from './migrate.js';
export { signerConfigFromEnv, parseSecretKey, type SignerConfig } from './config.js';
export { startSigner, type RunningSigner } from './run.js';
