// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Key custody: how a server turns a verified login subject into that user's
// custodial Nostr signing key.
//
// Every custodial provider (Telegram, email magic link, OIDC) ends in ONE
// rule: key = MAC(custody key, derivation message), re-MACed with a counter
// suffix on the astronomically unlikely out-of-range scalar. What differs per
// deployment is *where the MAC key lives*:
//
//   - `createSecretCustody`   — the MAC key is an env secret
//                               (NOSTR_DERIVATION_SECRET; today's behaviour).
//   - `createAwsKmsCustody`   — an AWS KMS HMAC_256 key (GenerateMac); the
//                               secret never leaves the HSM.
//   - `createGcpKmsCustody`   — a Cloud KMS HMAC_SHA256 key version (MacSign).
//   - `createMacCustody`      — any other MAC oracle (Vault transit, an HSM…).
//
// The KMS adapters take a minimal structural client so core carries no cloud
// SDK; the server wires the real client in (see docs/identity-custody.md).
//
// FROZEN: the derivation messages below. The Telegram message predates the
// `holons-identity-v1` prefix and must stay unprefixed — changing ANY of them
// (or the custody key) silently rotates every affected user's identity. New
// providers get new namespaces; existing ones never change. Intentional
// rotation goes through `withRotation` + `planKeyRotation`.

import { schnorr } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { IDENTITY_DERIVATION_PREFIX, type DerivedNostrKey } from './derive.js';

const enc = new TextEncoder();

/** Login providers whose key the server derives and holds (custodial). */
export type CustodialProvider = 'telegram' | 'email' | 'oidc';

export const CUSTODIAL_PROVIDERS: readonly CustodialProvider[] = ['telegram', 'email', 'oidc'];

/** A verified login subject: what the provider vouched for. */
export interface CustodialSubject {
  provider: CustodialProvider;
  /**
   * Provider-stable subject:
   *  - telegram: the numeric Telegram user id,
   *  - email:    the normalized address (see `normalizeEmail`),
   *  - oidc:     `oidcSubject(issuer, sub)`.
   */
  subject: string;
}

/**
 * The FROZEN message a subject's key is derived from (before the counter).
 * Telegram keeps its pre-prefix spelling so existing users keep their keys.
 */
export function custodialDerivationMessage(s: CustodialSubject): string {
  if (!s || !s.subject) throw new Error('custodialDerivationMessage: a subject is required');
  switch (s.provider) {
    case 'telegram':
      return `telegram:${s.subject}`;
    case 'email':
      return `${IDENTITY_DERIVATION_PREFIX}:email:${s.subject}`;
    case 'oidc':
      return `${IDENTITY_DERIVATION_PREFIX}:oidc:${s.subject}`;
    default:
      throw new Error(`custodialDerivationMessage: unknown provider ${(s as CustodialSubject).provider}`);
  }
}

/** A MAC oracle: HMAC-SHA256 under the custody key, wherever that key lives. */
export type MacFn = (message: Uint8Array) => Promise<Uint8Array> | Uint8Array;

/** Run the shared derivation rule against any MAC oracle. */
export async function deriveCustodialKey(mac: MacFn, s: CustodialSubject): Promise<DerivedNostrKey> {
  const base = custodialDerivationMessage(s);
  for (let i = 0; i < 1000; i++) {
    const candidate = await mac(enc.encode(base + (i ? `:${i}` : '')));
    if (!(candidate instanceof Uint8Array) || candidate.length !== 32) {
      throw new Error('key custody: MAC oracle must return 32 bytes (HMAC-SHA256)');
    }
    try {
      const publicKey = bytesToHex(schnorr.getPublicKey(candidate));
      return { privateKey: bytesToHex(candidate), publicKey };
    } catch {
      // out-of-range scalar — try the next counter
    }
  }
  throw new Error('failed to derive a valid Nostr key');
}

/** Where custodial keys come from. Servers hold exactly one (possibly rotating). */
export interface KeyCustody {
  /** Adapter family: `env-secret`, `aws-kms`, `gcp-kms`, or a custom label. */
  readonly kind: string;
  /**
   * Non-secret label of the custody key generation (e.g. `env:v1`, a KMS key
   * ARN). Recorded with rotation plans; never the secret itself.
   */
  readonly keyId: string;
  deriveKey(subject: CustodialSubject): Promise<DerivedNostrKey>;
  /**
   * A 32-byte key-encryption key for `context`, computed by the same MAC
   * oracle under a separate domain (`KEK_DERIVATION_PREFIX`), so it can
   * never collide with a user key. The NIP-46 signer wraps each row's data
   * key with it (envelope encryption); the custody secret itself never
   * leaves its adapter (env, AWS KMS, Cloud KMS).
   */
  wrappingKey(context: string): Promise<Uint8Array>;
}

/**
 * Domain prefix for key-encryption keys (`wrappingKey`). Distinct from every
 * FROZEN derivation message (`telegram:`, `holons-identity-v1:`), so a KEK
 * is never a user key. Frozen too: changing it orphans every wrapped row.
 */
export const KEK_DERIVATION_PREFIX = 'holons-signer-kek-v1';

/** Wrap any MAC oracle as a custody. */
export function createMacCustody(opts: { kind: string; keyId: string; mac: MacFn }): KeyCustody {
  if (!opts.kind || !opts.keyId) throw new Error('createMacCustody: kind and keyId are required');
  return {
    kind: opts.kind,
    keyId: opts.keyId,
    deriveKey: (s) => deriveCustodialKey(opts.mac, s),
    wrappingKey: async (context) => {
      if (!context) throw new Error('wrappingKey: a context is required');
      const k = await opts.mac(enc.encode(`${KEK_DERIVATION_PREFIX}:${context}`));
      if (!(k instanceof Uint8Array) || k.length !== 32) {
        throw new Error('key custody: MAC oracle must return 32 bytes (HMAC-SHA256)');
      }
      return k;
    },
  };
}

/**
 * Env-secret custody — byte-for-byte today's Telegram derivation
 * (HMAC-SHA256 keyed with the UTF-8 secret).
 */
export function createSecretCustody(opts: { secret: string; keyId?: string }): KeyCustody {
  const secret = (opts.secret ?? '').trim();
  if (!secret) throw new Error('createSecretCustody: NOSTR_DERIVATION_SECRET is not configured');
  const key = enc.encode(secret);
  return createMacCustody({
    kind: 'env-secret',
    keyId: opts.keyId || 'env:v1',
    mac: (m) => hmac(sha256, key, m),
  });
}

/** The slice of `@aws-sdk/client-kms` (`KMSClient#send(GenerateMacCommand)`) we need. */
export interface AwsKmsMacClient {
  generateMac(input: {
    KeyId: string;
    Message: Uint8Array;
    MacAlgorithm: 'HMAC_SHA_256';
  }): Promise<{ Mac?: Uint8Array }>;
}

/**
 * AWS KMS custody: an HMAC_256 KMS key; GenerateMac is the oracle. To keep
 * existing identities, create the KMS key with IMPORTED key material equal to
 * the current env secret's UTF-8 bytes — otherwise switching is a rotation.
 */
export function createAwsKmsCustody(opts: { keyId: string; client: AwsKmsMacClient }): KeyCustody {
  if (!opts.client) throw new Error('createAwsKmsCustody: a KMS client is required');
  return createMacCustody({
    kind: 'aws-kms',
    keyId: opts.keyId,
    mac: async (Message) => {
      const out = await opts.client.generateMac({ KeyId: opts.keyId, Message, MacAlgorithm: 'HMAC_SHA_256' });
      if (!out.Mac) throw new Error('aws-kms: GenerateMac returned no Mac');
      return out.Mac;
    },
  });
}

/** The slice of `@google-cloud/kms` (`KeyManagementServiceClient#macSign`) we need. */
export interface GcpKmsMacClient {
  macSign(req: { name: string; data: Uint8Array }): Promise<{ mac?: Uint8Array | null }>;
}

/** Cloud KMS custody: an HMAC_SHA256 crypto key VERSION resource name is the keyId. */
export function createGcpKmsCustody(opts: { keyVersionName: string; client: GcpKmsMacClient }): KeyCustody {
  if (!opts.client) throw new Error('createGcpKmsCustody: a Cloud KMS client is required');
  return createMacCustody({
    kind: 'gcp-kms',
    keyId: opts.keyVersionName,
    mac: async (data) => {
      const out = await opts.client.macSign({ name: opts.keyVersionName, data });
      if (!out.mac) throw new Error('gcp-kms: MacSign returned no mac');
      return out.mac;
    },
  });
}

// ---------------------------------------------------------------------------
// Rotation
// ---------------------------------------------------------------------------

/** A custody that also remembers the generations it replaced. */
export interface RotatingCustody extends KeyCustody {
  readonly previous: readonly KeyCustody[];
}

/** Current custody plus older generations (newest first) still able to derive. */
export function withRotation(current: KeyCustody, previous: readonly KeyCustody[] = []): RotatingCustody {
  return {
    kind: current.kind,
    keyId: current.keyId,
    deriveKey: (s) => current.deriveKey(s),
    wrappingKey: (c) => current.wrappingKey(c),
    previous: previous.filter((p) => p.keyId !== current.keyId),
  };
}

export interface KeyRotationPlan {
  subject: CustodialSubject;
  current: { keyId: string; publicKey: string };
  /** Older identities of the same subject the current key must take over. */
  previous: { keyId: string; publicKey: string }[];
}

/**
 * What a rotation means for one subject: the pubkey they sign with now and
 * the pubkeys earlier generations gave them. Empty `previous` = nothing to
 * migrate. The holder of both private keys (the server, at login) re-seats
 * the subject: the old key signs a link to the new one (member key linking)
 * so `_members` and authorship history follow. Public keys only — the plan is
 * safe to log or hand to a client.
 */
export async function planKeyRotation(
  custody: KeyCustody | RotatingCustody,
  subject: CustodialSubject,
): Promise<KeyRotationPlan> {
  const now = await custody.deriveKey(subject);
  const prev = 'previous' in custody ? custody.previous : [];
  const previous: KeyRotationPlan['previous'] = [];
  for (const p of prev) {
    const k = await p.deriveKey(subject);
    if (k.publicKey !== now.publicKey) previous.push({ keyId: p.keyId, publicKey: k.publicKey });
  }
  return { subject, current: { keyId: custody.keyId, publicKey: now.publicKey }, previous };
}

// ---------------------------------------------------------------------------
// Env wiring
// ---------------------------------------------------------------------------

export type EnvLike = Record<string, string | undefined>;

export interface CustodyClients {
  aws?: AwsKmsMacClient;
  gcp?: GcpKmsMacClient;
}

/**
 * Build the server's custody from env. Returns null when nothing is
 * configured (callers report "not configured").
 *
 *   KEY_CUSTODY                       env (default) | aws-kms | gcp-kms
 *   NOSTR_DERIVATION_SECRET           env adapter secret
 *   NOSTR_DERIVATION_KEY_ID           label for the env generation (default env:v1)
 *   KEY_CUSTODY_KMS_KEY_ID            AWS key id/ARN or GCP key-version name
 *   NOSTR_DERIVATION_SECRET_PREVIOUS  previous env secret(s), comma-separated,
 *                                     newest first — enables rotation plans
 *
 * KMS adapters need a client passed in `clients` (the server owns the SDK);
 * selecting one without a client throws so a misconfigured deploy fails loud.
 */
export function custodyFromEnv(env: EnvLike, clients: CustodyClients = {}): RotatingCustody | null {
  const kind = (env.KEY_CUSTODY || 'env').trim().toLowerCase();
  return buildCustody(env, clients, kind);
}

/**
 * The NIP-46 signer's key-encryption custody, read from its OWN keys so the
 * signer never needs `NOSTR_DERIVATION_SECRET` at runtime:
 *
 *   SIGNER_KEY_CUSTODY       env (default) | aws-kms | gcp-kms
 *   SIGNER_KEK_SECRET        env adapter secret (≥ 32 random bytes, hex/base64)
 *   SIGNER_KEK_KEY_ID        label for the env generation (default signer-env:v1)
 *   SIGNER_KMS_KEY_ID        AWS HMAC key id/ARN or GCP HMAC key-version name
 *   SIGNER_KEK_SECRET_PREVIOUS  older env KEK secrets, newest first (re-wrap on read)
 *
 * Same adapters and fail-loud rules as `custodyFromEnv`.
 */
export function signerCustodyFromEnv(env: EnvLike, clients: CustodyClients = {}): RotatingCustody | null {
  const kind = (env.SIGNER_KEY_CUSTODY || 'env').trim().toLowerCase();
  const mapped: EnvLike = {
    NOSTR_DERIVATION_SECRET: env.SIGNER_KEK_SECRET,
    NOSTR_DERIVATION_KEY_ID: env.SIGNER_KEK_KEY_ID || 'signer-env:v1',
    KEY_CUSTODY_KMS_KEY_ID: env.SIGNER_KMS_KEY_ID,
    NOSTR_DERIVATION_SECRET_PREVIOUS: env.SIGNER_KEK_SECRET_PREVIOUS,
  };
  return buildCustody(mapped, clients, kind, 'SIGNER_');
}

function buildCustody(env: EnvLike, clients: CustodyClients, kind: string, label = ''): RotatingCustody | null {
  let current: KeyCustody | null = null;
  if (kind === 'env' || kind === 'env-secret') {
    const secret = (env.NOSTR_DERIVATION_SECRET || '').trim();
    if (secret) current = createSecretCustody({ secret, keyId: (env.NOSTR_DERIVATION_KEY_ID || '').trim() || undefined });
  } else if (kind === 'aws-kms' || kind === 'gcp-kms') {
    const keyId = (env.KEY_CUSTODY_KMS_KEY_ID || '').trim();
    if (!keyId) throw new Error(`${label}KEY_CUSTODY=${kind} needs ${label ? 'SIGNER_KMS_KEY_ID' : 'KEY_CUSTODY_KMS_KEY_ID'}`);
    if (kind === 'aws-kms') {
      if (!clients.aws) throw new Error(`${label}KEY_CUSTODY=aws-kms: no AWS KMS client is wired into this server`);
      current = createAwsKmsCustody({ keyId, client: clients.aws });
    } else {
      if (!clients.gcp) throw new Error(`${label}KEY_CUSTODY=gcp-kms: no Cloud KMS client is wired into this server`);
      current = createGcpKmsCustody({ keyVersionName: keyId, client: clients.gcp });
    }
  } else {
    throw new Error(`${label}KEY_CUSTODY: unknown adapter "${kind}"`);
  }
  if (!current) return null;

  const previous = (env.NOSTR_DERIVATION_SECRET_PREVIOUS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((secret, i) => createSecretCustody({ secret, keyId: `${label ? 'signer-env' : 'env'}:previous-${i + 1}` }));
  return withRotation(current, previous);
}
