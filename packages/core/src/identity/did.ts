// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A person's key under a standard name: `did:nostr:<64-hex pubkey>`
// (https://nostrcg.github.io/did-nostr/, a work in progress at the Nostr
// Community Group).
//
// It is the SAME key, written the way systems outside Nostr expect an
// identifier. Nothing in Holons is keyed by it: records, seats and personal
// holons keep the hex pubkey, and the DID is computed from that when someone
// outside asks. A holon founded from a screen (`holon_…`) or a Telegram chat
// is not a key and has no `did:nostr`.
//
// The method has no key rotation: a new key is a new DID. Holons' own
// rotation proof (`@holons/core/auth` `keyRotationTemplate`) carries a
// person's seats over; the DID does not follow.

import { schnorr } from '@noble/curves/secp256k1';

export const DID_NOSTR_PREFIX = 'did:nostr:';

const HEX64 = /^[0-9a-f]{64}$/;

/** A real x-only secp256k1 key (on the curve), not merely 64 hex characters. */
function isXOnlyKey(hex: string): boolean {
  if (!HEX64.test(hex)) return false;
  try {
    schnorr.utils.lift_x(BigInt(`0x${hex}`));
    return true;
  } catch {
    return false;
  }
}

/** `did:nostr:<hex>` for a 64-hex pubkey; throws for anything that is not a key. */
export function didOf(pubkey: string): string {
  const hex = String(pubkey ?? '').toLowerCase();
  if (!isXOnlyKey(hex)) throw new Error('didOf: expected a 64-hex Nostr pubkey');
  return `${DID_NOSTR_PREFIX}${hex}`;
}

/** The 64-hex pubkey a `did:nostr` names, or null (another method, an npub, not a key). */
export function pubkeyOfDid(did: unknown): string | null {
  if (typeof did !== 'string') return null;
  const s = did.trim();
  if (s.slice(0, DID_NOSTR_PREFIX.length).toLowerCase() !== DID_NOSTR_PREFIX) return null;
  const hex = s.slice(DID_NOSTR_PREFIX.length);
  return isXOnlyKey(hex) ? hex : null;
}

/**
 * The key as a Multikey: multibase base16-lower (`f`) over the secp256k1-pub
 * multicodec (0xe7 0x01), the even-y parity byte (0x02) and the x coordinate.
 */
export function publicKeyMultibaseOf(pubkey: string): string {
  return `fe70102${pubkeyOfDid(didOf(pubkey))}`;
}

export interface DidService {
  id: string;
  type: 'Relay';
  serviceEndpoint: string;
}

export interface DidDocument {
  '@context': string[];
  id: string;
  type: 'DIDNostr';
  verificationMethod: { id: string; type: 'Multikey'; controller: string; publicKeyMultibase: string }[];
  authentication: string[];
  assertionMethod: string[];
  service?: DidService[];
}

/** A relay URL as the spec writes one: ws(s), and an origin ends in a slash. */
function relayEndpoint(raw: string): string | null {
  try {
    const u = new URL(String(raw).trim());
    if (u.protocol !== 'wss:' && u.protocol !== 'ws:') return null;
    if (u.username || u.password) return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * The DID document of a key: the key itself, and the relays to find its
 * owner on when the caller names some. Nothing else — it never says who the
 * person is (no profile, no `alsoKnownAs`): a key is public, the sign-ins
 * that open it are not.
 */
export function didDocument(pubkey: string, opts: { relays?: readonly string[] } = {}): DidDocument {
  const did = didOf(pubkey);
  const relays = [...new Set((opts.relays ?? []).map(relayEndpoint).filter((r): r is string => !!r))];
  return {
    '@context': ['https://www.w3.org/ns/did/v1', 'https://www.w3.org/ns/cid/v1', 'https://w3id.org/nostr/context'],
    id: did,
    type: 'DIDNostr',
    verificationMethod: [{ id: `${did}#key1`, type: 'Multikey', controller: did, publicKeyMultibase: publicKeyMultibaseOf(pubkey) }],
    authentication: ['#key1'],
    assertionMethod: ['#key1'],
    ...(relays.length ? { service: relays.map((r, i) => ({ id: `${did}#relay${i + 1}`, type: 'Relay' as const, serviceEndpoint: r })) } : {}),
  };
}

/** Where a server answers for a key: `/.well-known/did/nostr/<hex>.json`. */
export function didDocumentPath(pubkey: string): string {
  return `/.well-known/did/nostr/${pubkeyOfDid(didOf(pubkey))}.json`;
}

/** The pubkey a well-known path asks for (`<hex>.json`, lowercase), or null. */
export function pubkeyOfDidDocumentFile(file: unknown): string | null {
  const m = /^([0-9a-f]{64})\.json$/.exec(String(file ?? ''));
  return m && isXOnlyKey(m[1]) ? m[1] : null;
}
