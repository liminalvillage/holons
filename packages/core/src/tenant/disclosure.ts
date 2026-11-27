// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What an org tenant on the SHARED tier must be told: what the shared relay
// sees in clear and what it only sees as ciphertext. One honest statement,
// owned here so every surface (web admin, docs, legal draft) says the same
// thing. Null for any other tier — the private relay has its own model
// (docs/business/tenant-isolation.md).

import type { TenantProfile } from './profile.js';

export interface TierDisclosure {
  tier: 'shared';
  /** One-line summary for a banner. */
  summary: string;
  /** Content the relay (and anyone reading it) only sees as ciphertext. */
  encrypted: string[];
  /** What stays visible to the relay operator and to anyone who can read the relay. */
  visible: string[];
}

export function sharedTierDisclosure(tenant: TenantProfile): TierDisclosure | null {
  if (tenant.edition !== 'org' || tenant.relayMode !== 'shared') return null;
  return {
    tier: 'shared',
    summary:
      'This organisation runs on a shared relay. The content of your records is encrypted; the metadata around it is not.',
    encrypted: [
      'The content of every record in every lens that can be sealed: tasks, events, expenses, notes, inventory, roles, and so on.',
      'The signing key of each member: it stays in your tenant signer and never reaches a browser.',
    ],
    visible: [
      'Which holon and which lens a record belongs to, its record id, the namespace, who signed it and when (event tags, pubkeys and timestamps).',
      'Lenses that cannot be sealed because membership and authority are checked from them: settings, members (the roster and roles), key vault (wrapped keys only), member profiles (names, avatars) and the protocol logs.',
      'Protocol events published directly: group state and its name, join requests, and the recipient of direct messages.',
      'Traffic patterns: event sizes, timing and which keys connect.',
      'Anyone on the internet can connect to a shared relay and read this metadata. Nothing is published to the wider Nostr network (federation, scalespace and public projections are off) unless an admin enables it.',
    ],
  };
}

/** The tenant facts a client may know (non-secret): served by `/api/auth/config`. */
export interface TenantPublicInfo {
  edition: TenantProfile['edition'];
  id: string | null;
  /** `community`, an org's `private` relay, or an org on the `shared` relays. */
  tier: 'community' | 'private' | 'shared';
  relayMode: TenantProfile['relayMode'];
  /** The honest statement of what the shared relay sees; null on other tiers. */
  disclosure: TierDisclosure | null;
}

export function tenantPublicInfo(tenant: TenantProfile): TenantPublicInfo {
  return {
    edition: tenant.edition,
    id: tenant.id,
    tier: tenant.edition !== 'org' ? 'community' : tenant.relayMode,
    relayMode: tenant.relayMode,
    disclosure: sharedTierDisclosure(tenant),
  };
}
