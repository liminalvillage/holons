// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/privacy
 *
 * A private scope — a lens, or one card of it — is sealed on the relays
 * (NIP-44) and read by an audience of HOLONS: the owner holon always, and
 * whichever holons it is shared with. Core resolves each holon to the keys
 * that read on its behalf (a personal holon's key and its linked keys; a
 * group holon's NIP-29 state) and the holosphere hands those keys out as
 * NIP-17 grants. No surface ever sees or types a key.
 *
 * A whole holon is sealed with `sealHolon` (the holon-wide scope, lens
 * `HOLON_SCOPE`): what an organisation tenant does to every holon.
 *
 * Verbs: `lock`, `unlock`, `share`, `unshare`; `audience` to read; `sync`
 * when membership changed; `privacyOfHolon` for the flags alone;
 * `unsharedOutbound`/`shareWithPartner` when federating (a link hands out no key).
 * See packages/holosphere/PRIVACY.md.
 */

export {
  audience,
  ensureHolonSealed,
  isHolonSealed,
  isLocked,
  lock,
  privacyOfHolon,
  sealHolon,
  share,
  sync,
  syncScope,
  takeOver,
  unlock,
  unshare,
} from './audience.js';
export { lensesToShare, shareWithPartner, unsharedOutbound } from './partner.js';
export { holonReaders, type HolonReadersOptions } from './readers.js';
export {
  assertPrivatizable,
  audienceTag,
  holonOfTag,
  holonsOf,
  isPubkeyHolonId,
  normScope,
  type PrivatizableContext,
} from './scope.js';
export {
  GRANT_SUBJECT,
  GRANT_TYPE,
  GRANT_VERSION,
  HOLON_SCOPE,
  NEVER_PRIVATE_LENSES,
  type Audience,
  type AudienceEntry,
  type AudienceStatus,
  type AudienceTag,
  type GrantPayload,
  type HolonReaders,
  type LockedScopes,
  type ReaderKind,
  type Scope,
  type SyncReport,
} from './types.js';
