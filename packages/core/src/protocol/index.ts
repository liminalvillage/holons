// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/protocol — plural consensus over one immutable event space.
 *
 * Nostr keeps the signed claims (holosphere's append-only lenses, kind
 * 1808). A holon derives its own reality from them:
 *
 *     Reality_H = collapse(verified entries ∩ accepted signers of H, rules of H)
 *
 * Five record types carry it — Action, Attestation, Membership, Policy,
 * Checkpoint — and this module owns what each one means: who counts as of
 * when (`membership`), which key acts for which party (`identity`), the
 * lens's rule (`policy`), the reduce itself (`reduce`) and the root a signer
 * publishes so readers can compare folds (`checkpoint`), and how a
 * partner's accepted entries enter a holon's own fold (`federation`).
 * Domains (flows, governance) bring the fold and the validation; UIs render
 * the result.
 */

export type { AcceptedActors, Appendable, LogEvent, LogRefs, Policy, RefsInput, Role } from './types.js';
export { byLogOrder } from './types.js';

export {
  MEMBERS_LENS,
  POLICY_LENS,
  CHECKPOINTS_LENS,
  PROTOCOL_LENSES,
  LOG_KIND,
  logTemplate,
  type LogTemplateInput,
  action,
  attestation,
  attestationTarget,
  attestationVerdict,
  isAction,
  isAttestation,
  isCheckpoint,
  isPolicy,
  recordType,
  type ActionRecord,
  type AttestationRecord,
  type CheckpointRecord,
  type PolicyRecord,
  type ProtocolRecord,
  type RecordType,
} from './events.js';

export {
  actorsFromMembersLog,
  bootstrapActors,
  resolveAcceptedActors,
  nextMembersAt,
  readMembersLog,
  syncMembersLog,
  seatMembers,
  isAmbassadorOf,
  type BootstrapInput,
  type MembersSyncOptions,
  type MembersSyncResult,
  type MembershipEnvelope,
} from './membership.js';

export {
  HOLON_ID_PREFIX,
  HOLON_ID_RE,
  LEGACY_HOLON_ID_PREFIX,
  addHolonMember,
  foundHolon,
  foundNewHolon,
  foundingAuthority,
  holonMembers,
  isHolonId,
  isTelegramChatId,
  myHolonRole,
  newHolonId,
  newHolonIdFor,
  removeHolonMember,
  syncFoundingAuthority,
  type FoundHolonOptions,
  type FoundHolonResult,
  type FoundingAuthority,
} from './founding.js';

export { createPartyResolver, partiesFromAttestations, signerParty, type PartyResolver, type PartyResolverInput } from './identity.js';

export { DEFAULT_POLICY, LENS_DEFAULT_POLICIES, POLICY_ROLES, defaultPolicyFor, normalizePolicy, policyRecord, foldPolicies, policyFor, samePolicy } from './policy.js';

export {
  collapse,
  type CollapseInput,
  type CollapseResult,
  type EntryStatus,
  type HoldReason,
  type Judged,
  type RejectReason,
  type Verdict,
} from './reduce.js';

export {
  EMPTY_ROOT,
  merkleRoot,
  epochOf,
  entriesInEpoch,
  buildCheckpoint,
  verifyCheckpoint,
  foldCheckpoints,
  checkpointKey,
  type CheckpointVerdict,
} from './checkpoint.js';

export { bootstrapFromLenses, trustedIdentityProviders, type LensBootstrap, type LensBootstrapInput } from './bootstrap.js';

export { lensContext, type LensContext, type LensContextInput } from './context.js';

export {
  federatedActors,
  importPartnerLog,
  importPartnerLogs,
  partnerFromKey,
  pinnedPartners,
  readPartnerLogs,
  type FederatedActors,
  type PartnerImport,
  type PartnerLog,
} from './federation.js';
