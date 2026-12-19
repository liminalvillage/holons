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
  /**
   * Every lens a shared-tier instance writes in the clear: the lenses that can
   * never be sealed, the append-only logs and the global holon registry
   * (a spec keeps this in step with core's lists).
   */
  plainLenses: string[];
}

/** See `TierDisclosure.plainLenses`. */
export const SHARED_TIER_PLAIN_LENSES: readonly string[] = Object.freeze([
  // never private (privacy/types NEVER_PRIVATE_LENSES)
  'settings', '_vault', '_members', '_check', 'users', 'federation', 'holons_registry', 'schemas', 'hubclaims', 'inviteredemptions', 'genes',
  // append-only logs (holosphere/factory APPEND_LENSES)
  '_policy', '_checkpoints', 'flow_claims', 'flow_mints', 'flow_rights', 'governance_votes', 'premium_grants',
]);

const CHANNEL_WORDS = { federation: 'federation', h3: 'scalespace', projections: 'public projections' } as const;

/** The closing sentence: which public fan-outs this deployment keeps off. */
function publicationSentence(tenant: TenantProfile): string {
  const off = (Object.keys(CHANNEL_WORDS) as (keyof typeof CHANNEL_WORDS)[])
    .filter((ch) => !tenant.publication[ch])
    .map((ch) => CHANNEL_WORDS[ch]);
  const head = 'Anyone on the internet can connect to a shared relay and read this metadata.';
  if (!off.length) return head;
  const list = off.length === 1 ? off[0] : `${off.slice(0, -1).join(', ')} and ${off[off.length - 1]}`;
  return `${head} Nothing is published to the wider Nostr network through ${list} (${off.length === 1 ? 'it is' : 'they are'} off) unless an admin enables ${off.length === 1 ? 'it' : 'them'}.`;
}

export function sharedTierDisclosure(tenant: TenantProfile): TierDisclosure | null {
  if (tenant.edition !== 'org' || tenant.relayMode !== 'shared') return null;
  return {
    tier: 'shared',
    summary:
      'This organisation runs on a shared relay. The content of your records is encrypted; the metadata around it is not.',
    encrypted: [
      'The content of every record in every lens that can be sealed: tasks, events, expenses, notes, inventory, roles, and so on.',
      'The signing key of each member never reaches the relay: it is on their own device, and a copy is kept sealed in their Holons ID account.',
    ],
    visible: [
      'Which holon and which lens a record belongs to, its record id, the namespace, who signed it and when (event tags, pubkeys and timestamps).',
      'Lenses that cannot be sealed because membership and authority are checked from them: settings (including the organization record and the team tree: names, descriptions, leads), members (the roster and roles), key vault (wrapped keys only), member profiles (names, avatars) and the protocol logs.',
      'The global holon registry: the name and purpose of the organization and of each team, in a public index anyone can list.',
      'Invite redemptions: the key of each person who accepted an invite and the name they chose (never the invite email or token).',
      'Append-only logs: fund allocation claims, mints and rights, and governance votes, if those modules are used; and AI premium grants (which holon has premium until when, and how it was paid — never card or account details).',
      'Protocol events published directly: group state and its name, join requests, and the recipient of direct messages.',
      'Traffic patterns: event sizes, timing and which keys connect.',
      ...(tenant.publication.federation
        ? ['Connections between organizations (divisions and other connected organizations): which ones are linked and which kinds of records flow between them.']
        : []),
      publicationSentence(tenant),
    ],
    plainLenses: [...SHARED_TIER_PLAIN_LENSES],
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
