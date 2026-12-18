// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The signer's env. Fails closed: a missing key or secret stops it starting.
//
//   SIGNER_NSEC                bunker key (hex or nsec); its pubkey is SIGNER_PUBKEY
//   SIGNER_RELAYS              tenant relay(s) the bunker listens on (default HOLOSPHERE_RELAYS)
//   SIGNER_API_SECRET          shared with the web server (≥ 32 chars)
//   SIGNER_HTTP_PORT / _HOST   control API (default 7790 on 127.0.0.1)
//   SIGNER_STORE               json (default) | memory
//   SIGNER_STORE_DIR           json store directory
//   SIGNER_KEY_CUSTODY, SIGNER_KEK_SECRET, SIGNER_KMS_KEY_ID, …   → core signerCustodyFromEnv
//   SIGNER_ROLE_KINDS          JSON {role: [kinds]} overrides
//   SIGNER_RATE_PER_MIN, SIGNER_SUBJECT_RATE_PER_MIN, SIGNER_MAX_CLIENT_TTL_S
//   SIGNER_KEY_CACHE_TTL_S     seconds an opened key stays in memory (default 300, 0 = never)
//   SIGNER_RELAY_PUBKEY        the tenant relay's key (NIP-11 `self`) whose NIP-43 8001
//                              removals revoke that member's clients; default:
//                              discovered from NIP-11; `off` disables
//   SIGNER_TENANT_RELAY        `shared` (or HOLONS_TENANT_RELAY=shared): the bunker rides a shared
//                              community relay with no NIP-43 gateway, so the removal follower
//                              is OFF and offboarding is the control API (`suspend` by pubkey,
//                              called by the web admin flow). Default `private`.
//   SIGNER_LAZY_IMPORT=1       transitional: derive unknown subjects from NOSTR_DERIVATION_SECRET
//   SIGNER_LAZY_IMPORT=telegram   the same for the listed sign-in providers only (comma-separated).
//                              Holons ID keeps this on: a Telegram sign-in opens the key the
//                              bot already uses for that person; every other account is new.
//   SIGNER_ALLOW_RELEASE=1     Holons ID only: a key may leave for the person's own device,
//                              sealed to that device's client key. A tenant signer leaves it off.

import { decode as nip19decode } from 'nostr-tools/nip19';
import { hexToBytes } from '@noble/hashes/utils';
import {
  CUSTODIAL_PROVIDERS,
  createSecretCustody,
  signerCustodyFromEnv,
  type CustodyClients,
  type EnvLike,
  type KeyCustody,
  type RotatingCustody,
} from '@holons/core/auth';
import type { SignerPolicy } from './policy.js';

export interface SignerConfig {
  bunkerSecretKey: Uint8Array;
  relays: string[];
  apiSecret: string;
  httpPort: number;
  httpHost: string;
  store: { kind: 'json'; dir: string } | { kind: 'memory' };
  custody: RotatingCustody;
  policy: SignerPolicy;
  keyCacheTtlMs: number;
  importFrom: KeyCustody | null;
  /** Sign-in providers `importFrom` answers for; null = all. */
  importProviders: string[] | null;
  /** May keys leave for a person's own device (Holons ID)? */
  allowRelease: boolean;
  /** NIP-43 offboarding source: undefined = discover (NIP-11), null = off. */
  relayPubkey?: string | null;
}

export function parseSecretKey(input: string): Uint8Array {
  const v = String(input || '').trim();
  if (/^[0-9a-f]{64}$/i.test(v)) return hexToBytes(v.toLowerCase());
  if (v.startsWith('nsec1')) {
    const d = nip19decode(v);
    if (d.type === 'nsec') return d.data as Uint8Array;
  }
  throw new Error('SIGNER_NSEC must be a 64-hex secret key or an nsec');
}

const TRUTHY = ['1', 'true', 'on', 'yes'];
const FALSY = ['0', 'false', 'off', 'no'];

const num = (v: string | undefined, d: number) => (v !== undefined && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

export function signerConfigFromEnv(env: EnvLike, clients: CustodyClients = {}): SignerConfig {
  if (!env.SIGNER_NSEC) throw new Error('SIGNER_NSEC is required (holons-signer keygen prints one)');
  const bunkerSecretKey = parseSecretKey(env.SIGNER_NSEC);
  const relays = String(env.SIGNER_RELAYS || env.HOLOSPHERE_RELAYS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const r of relays) if (!/^wss?:\/\//.test(r)) throw new Error(`SIGNER_RELAYS: not a ws(s) URL: ${r}`);
  if (!relays.length) throw new Error('SIGNER_RELAYS (or HOLOSPHERE_RELAYS) is required: the tenant relay');
  const apiSecret = String(env.SIGNER_API_SECRET || '');
  if (apiSecret.length < 32) throw new Error('SIGNER_API_SECRET must be at least 32 characters');
  const custody = signerCustodyFromEnv(env, clients);
  if (!custody) throw new Error('SIGNER_KEK_SECRET (or SIGNER_KEY_CUSTODY=aws-kms|gcp-kms) is required');
  const storeKind = String(env.SIGNER_STORE || 'json').trim().toLowerCase();
  let store: SignerConfig['store'];
  if (storeKind === 'memory') store = { kind: 'memory' };
  else if (storeKind === 'json') {
    if (!env.SIGNER_STORE_DIR) throw new Error('SIGNER_STORE_DIR is required for SIGNER_STORE=json');
    store = { kind: 'json', dir: env.SIGNER_STORE_DIR };
  } else throw new Error(`SIGNER_STORE: unknown adapter "${storeKind}" (json | memory; a DB adapter implements SignerStore)`);
  let roleKinds: SignerPolicy['roleKinds'] = {};
  if (env.SIGNER_ROLE_KINDS) {
    try {
      roleKinds = JSON.parse(env.SIGNER_ROLE_KINDS);
    } catch {
      throw new Error('SIGNER_ROLE_KINDS must be JSON {role: [kinds]}');
    }
  }
  let importFrom: KeyCustody | null = null;
  let importProviders: string[] | null = null;
  const lazy = String(env.SIGNER_LAZY_IMPORT || '').trim().toLowerCase();
  if (lazy && !FALSY.includes(lazy)) {
    if (!TRUTHY.includes(lazy)) {
      importProviders = lazy.split(',').map((s) => s.trim()).filter(Boolean);
      const unknown = importProviders.filter((p) => !(CUSTODIAL_PROVIDERS as readonly string[]).includes(p));
      if (unknown.length || !importProviders.length) {
        throw new Error(`SIGNER_LAZY_IMPORT: expected 1, or sign-in providers (${CUSTODIAL_PROVIDERS.join(', ')}); got "${lazy}"`);
      }
    }
    if (!env.NOSTR_DERIVATION_SECRET) throw new Error('SIGNER_LAZY_IMPORT needs NOSTR_DERIVATION_SECRET');
    importFrom = createSecretCustody({ secret: env.NOSTR_DERIVATION_SECRET });
  }
  return {
    bunkerSecretKey,
    relays,
    apiSecret,
    httpPort: num(env.SIGNER_HTTP_PORT, 7790),
    httpHost: String(env.SIGNER_HTTP_HOST || '127.0.0.1'),
    store,
    custody,
    policy: {
      roleKinds,
      perClientPerMinute: num(env.SIGNER_RATE_PER_MIN, 240),
      perSubjectPerMinute: num(env.SIGNER_SUBJECT_RATE_PER_MIN, 600),
      maxClientTtlS: num(env.SIGNER_MAX_CLIENT_TTL_S, 7 * 24 * 3600),
    },
    keyCacheTtlMs: num(env.SIGNER_KEY_CACHE_TTL_S, 300) * 1000,
    importFrom,
    importProviders,
    allowRelease: TRUTHY.includes(String(env.SIGNER_ALLOW_RELEASE || '').trim().toLowerCase()),
    relayPubkey: isSharedTier(env) ? null : relayPubkeyFrom(env.SIGNER_RELAY_PUBKEY),
  };
}

/** Is the signer on a shared community relay (no NIP-43 gateway to follow)? */
export function isSharedTier(env: EnvLike): boolean {
  const v = String(env.SIGNER_TENANT_RELAY || env.HOLONS_TENANT_RELAY || '').trim().toLowerCase();
  if (!v || ['private', 'own', 'dedicated'].includes(v)) return false;
  if (['shared', 'community', 'public'].includes(v)) return true;
  throw new Error(`SIGNER_TENANT_RELAY: unknown relay mode "${v}" (private | shared)`);
}

function relayPubkeyFrom(v: string | undefined): string | null | undefined {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return undefined;
  if (['off', 'false', '0', 'no'].includes(s)) return null;
  if (!/^[0-9a-f]{64}$/.test(s)) throw new Error('SIGNER_RELAY_PUBKEY must be the relay key (64 hex) or "off"');
  return s;
}
