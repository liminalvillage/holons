// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The shapes of an organization (the Business edition's tenant).
 *
 * An organization IS a holon: a key-founded `holon_…` whose signed `_members`
 * log carries RBAC ranks (holosphere/capabilities.js). Its teams are holons
 * too, each with its own `_members` log — a manager of team X is a key seated
 * as `manager` in X's log. The organization record and the team tree live in
 * GUARDED settings fields of the organization holon, so only an ambassador's
 * (owner's or admin's) envelope ever decides them.
 */

import type { RbacRole } from 'holosphere/capabilities.js';
import type { Edition } from '../edition/features.js';

export type { RbacRole, Edition };

/** The edition id an organization runs (the capability table's deny-by-default edition). */
export const ORG_EDITION = 'org' as const satisfies Edition;

/** The settings field (guarded) that holds the organization record. */
export const ORGANIZATION_FIELD = 'organization';
/** The settings field (guarded) that holds the team tree. */
export const TEAMS_FIELD = 'orgTeams';
/** The lens invites live in, inside the organization holon. */
export const INVITES_LENS = 'invites';
/** The lens invitees sign their redemptions into, inside the organization holon. */
export const REDEMPTIONS_LENS = 'inviteredemptions';

/**
 * The organization's own defaults. Which modules are on is NOT here: that is
 * the edition's feature registry plus `settings.features` (core/edition).
 */
export interface OrganizationSettings {
  /** The role an invite offers when the inviter names none. */
  defaultInviteRole: RbacRole;
  /** How long an invite stays redeemable, in days. */
  inviteTtlDays: number;
}

/** The organization (tenant) record — `settings.organization` of its holon. */
export interface Organization {
  /** The organization holon's id. */
  id: string;
  name: string;
  /** URL-safe handle (lowercase, hyphenated). */
  slug: string;
  edition: Edition;
  /** Commercial plan — a placeholder until billing lands (`trial` by default). */
  plan: string;
  /** The primary owner's key (the billing contact); the `_members` log decides who else is an owner. */
  owner: string;
  /**
   * The organization this one is a division of. Only half of the link: a
   * division counts once the parent's federation record names it too
   * (`./divisions.ts`), so neither side can claim the other alone.
   */
  parentId?: string;
  settings: OrganizationSettings;
  /** Unix ms. */
  createdAt: number;
  updatedAt?: number;
}

export type TeamKind = 'team' | 'department' | 'circle';

/** One team — a sub-holon of the organization. */
export interface Team {
  /** The team holon's id. */
  id: string;
  name: string;
  kind: TeamKind;
  /** The team this one reports to; null for a top-level team (reports to the organization). */
  parentId: string | null;
  /** The key that leads the team (seated as its manager). */
  lead: string | null;
  description?: string;
  archived?: boolean;
  /** Unix ms. */
  createdAt: number;
}

/** A team with its children, as the tree reads it. */
export interface TeamNode {
  team: Team;
  depth: number;
  children: TeamNode[];
}

export type InviteStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

/**
 * A pending seat. The invite key's SECRET is the token mailed to the invitee
 * (never stored); the record holds only its public half, so a redemption is
 * a signature anyone can verify and nobody else can forge.
 */
export interface Invite {
  id: string;
  /** The organization holon. */
  org: string;
  email: string;
  /** The rank the seat carries (in the team when `team` is set, else in the organization). */
  role: RbacRole;
  /** The team the invitee joins, or null for an organization-level seat. */
  team: string | null;
  /** x-only public key of the token (hex). */
  invitePubkey: string;
  /** Who sent it (must be the envelope's signer). */
  invitedBy: string;
  /** Unix ms. */
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'accepted' | 'revoked';
  acceptedBy?: string;
  acceptedAt?: number;
  revokedAt?: number;
  /** A note for the invitee (shown in the email). */
  message?: string;
}

/** An invitee's signed claim on an invite: "seat THIS key", proven with the token. */
export interface InviteRedemption {
  /** `${inviteId}:${pubkey}` — one record per invite and key, so nobody can overwrite another's. */
  id: string;
  inviteId: string;
  /** The key to seat (must be the envelope's signer). */
  pubkey: string;
  /** Schnorr signature by the invite key over the redemption message. */
  proof: string;
  name?: string;
  /** Unix ms. */
  at: number;
}

/** One person in the organization, as the admin area lists them. */
export interface OrgMember {
  pubkey: string;
  /** Rank in the organization's own log, or null when seated only in teams. */
  rank: RbacRole | null;
  teams: Array<{ team: string; rank: RbacRole }>;
}
