// SPDX-License-Identifier: AGPL-3.0-or-later
/** NIP-43 relay access: claims, proofs and request templates (see relay-access.js). */
export const NIP43_ROLE_KIND: 33534;
export const NIP43_MEMBERS_KIND: 13534;
export const NIP43_ADD_KIND: 8000;
export const NIP43_REMOVE_KIND: 8001;
export const NIP43_JOIN_KIND: 28934;
export const NIP43_INVITE_KIND: 28935;
export const NIP43_LEAVE_KIND: 28936;
export const NIP46_KIND: 24133;
export const REQUEST_WINDOW_SEC: number;

export interface RelayClaimParts {
  nonce: string;
  exp: number;
  to: string | null;
  sig: string;
  body: string;
}

/** A claim plus, for a claim targeted at another key, the target's proof. */
export interface RelayTicket {
  claim: string;
  proof?: string;
}

export interface EventTemplate {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

export function mintClaim(opts: { relaySecretKey: string | Uint8Array; to?: string | null; ttlSec?: number; now?: number; nonce?: string }): string;
export function readClaim(claim: string): RelayClaimParts | null;
export function verifyClaim(claim: string, relayPubkey: string, now?: number): { ok: true; claim: RelayClaimParts } | { ok: false; reason: 'invalid' | 'expired' };
export function claimProofDigest(claim: string, joiner: string): Uint8Array;
export function signClaimProof(claim: string, joiner: string, targetSecretKey: string | Uint8Array): string;
export function verifyClaimProof(claim: string, joiner: string, proof: string, target: string): boolean;
export function joinRequestTemplate(ticket: RelayTicket, created_at?: number): EventTemplate;
export function leaveRequestTemplate(created_at?: number): EventTemplate;
export function relayInfoUrl(relayUrl: string): string;
export function supportsNip43(info: unknown): boolean;
export function tagValue(event: { tags?: string[][] } | null | undefined, name: string): string | undefined;
export function isProtected(event: { tags?: string[][] } | null | undefined): boolean;
