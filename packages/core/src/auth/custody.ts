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
// The same rule also produces the deployment's service keys (identity
// provider, shift coordinator) — see `ServiceSubject`.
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
import {
  IDENTITY_DERIVATION_PREFIX,
  IDENTITY_PROVIDER_CONTEXT,
  SHIFT_COORDINATOR_CONTEXT,
  BILLING_CONTEXT,
  SIGNAL_MEMBER_CONTEXT,
  WHATSAPP_MEMBER_CONTEXT,
  type DerivedNostrKey,
} from './derive.js';

const enc = new TextEncoder();

/**
 * Login providers whose key the server derives and holds (custodial). A chat
 * app (`whatsapp`, `signal`) signs in through its bot (`chat-login.ts`): its
 * subject is the chat account id, so the session's key IS the member key the
 * bot derives for that account in its groups.
 */
export type CustodialProvider = 'telegram' | 'email' | 'oidc' | ChatSurface;

export const CUSTODIAL_PROVIDERS: readonly CustodialProvider[] = ['telegram', 'email', 'oidc', 'whatsapp', 'signal'];

/** A verified login subject: what the provider vouched for. */
export interface CustodialSubject {
  provider: CustodialProvider;
  /**
   * Provider-stable subject:
   *  - telegram: the numeric Telegram user id,
   *  - email:    the normalized address (see `normalizeEmail`),
   *  - oidc:     `oidcSubject(issuer, sub)`,
   *  - whatsapp / signal: the chat account id (`chatMemberSubject`).
   */
  subject: string;
}

/**
 * Deployment-level keys the same custody key produces: the identity provider
 * (author of kind-31926 attestations), the shift coordinator (author of
 * kind-31923 occurrences) and billing (author of AI premium grants).
 */
export type ServiceKeyName = 'identity-provider' | 'shift-coordinator' | 'billing';

// FROZEN contexts, shared with derive.ts so both spellings stay one string.
const SERVICE_KEY_CONTEXTS: ReadonlyMap<string, string> = new Map<ServiceKeyName, string>([
  ['identity-provider', IDENTITY_PROVIDER_CONTEXT],
  ['shift-coordinator', SHIFT_COORDINATOR_CONTEXT],
  ['billing', BILLING_CONTEXT],
]);

export const SERVICE_KEY_NAMES: readonly ServiceKeyName[] = ['identity-provider', 'shift-coordinator', 'billing'];

/**
 * A service key as a derivation subject. Deliberately NOT a
 * `CustodialSubject`: nobody logs in as one, so no session, signer row or
 * `CUSTODIAL_PROVIDERS` entry can ever name a service key.
 */
export interface ServiceSubject {
  provider: 'service';
  subject: ServiceKeyName;
}

/**
 * Chat transports whose group participants the server holds keys for. Also
 * login providers (see `CustodialProvider`): signing in with a chat app
 * lands on the very key the bot uses for that account.
 */
export type ChatSurface = 'whatsapp' | 'signal';

export const CHAT_SURFACES: readonly ChatSurface[] = [WHATSAPP_MEMBER_CONTEXT, SIGNAL_MEMBER_CONTEXT] as ChatSurface[];

/**
 * A chat-group participant as a derivation subject: `subject` is the
 * transport's stable account id (a WhatsApp LID, else the phone-number user
 * part; a Signal ACI). It never leaves the server: only the derived pubkey
 * is written to relays, so no phone number ends up in a signed public event.
 */
export interface ChatMemberSubject {
  provider: ChatSurface;
  subject: string;
}

/**
 * The subject for a chat participant, normalised the one way: trimmed, and a
 * Signal ACI (a UUID) lower-cased. Throws for an unknown surface or empty id.
 */
export function chatMemberSubject(surface: ChatSurface, memberId: string): ChatMemberSubject {
  if (!CHAT_SURFACES.includes(surface)) throw new Error(`chatMemberSubject: unknown chat surface ${surface}`);
  let id = String(memberId ?? '').trim();
  if (surface === 'signal') id = id.toLowerCase();
  if (!id) throw new Error('chatMemberSubject: a member id is required');
  return { provider: surface, subject: id };
}

/** Anything a custody derives a key for: a login subject, a chat participant or a service key. */
export type KeySubject = CustodialSubject | ChatMemberSubject | ServiceSubject;

/**
 * The FROZEN message a subject's key is derived from (before the counter).
 * Telegram keeps its pre-prefix spelling so existing users keep their keys.
 */
export function custodialDerivationMessage(s: KeySubject): string {
  if (!s || !s.subject) throw new Error('custodialDerivationMessage: a subject is required');
  switch (s.provider) {
    case 'service': {
      const context = SERVICE_KEY_CONTEXTS.get(s.subject);
      if (!context) throw new Error(`custodialDerivationMessage: unknown service key ${s.subject}`);
      return `${IDENTITY_DERIVATION_PREFIX}:${context}`;
    }
    case 'telegram':
      return `telegram:${s.subject}`;
    case 'email':
      return `${IDENTITY_DERIVATION_PREFIX}:email:${s.subject}`;
    case 'oidc':
      return `${IDENTITY_DERIVATION_PREFIX}:oidc:${s.subject}`;
    case 'whatsapp':
    case 'signal':
      return `${IDENTITY_DERIVATION_PREFIX}:${s.provider}:${s.subject}`;
    default:
      throw new Error(`custodialDerivationMessage: unknown provider ${(s as KeySubject).provider}`);
  }
}

/** A MAC oracle: HMAC-SHA256 under the custody key, wherever that key lives. */
export type MacFn = (message: Uint8Array) => Promise<Uint8Array> | Uint8Array;

/**
 * A MAC oracle that answers at once: the custody key is in this process (an
 * env secret). A KMS is never one.
 */
export type SyncMacFn = (message: Uint8Array) => Uint8Array;

const counterMessage = (base: string, i: number) => enc.encode(base + (i ? `:${i}` : ''));

/** One MAC output as a keypair, or null for an out-of-range scalar (try the next counter). */
function keyFromMac(candidate: Uint8Array): DerivedNostrKey | null {
  if (!(candidate instanceof Uint8Array) || candidate.length !== 32) {
    throw new Error('key custody: MAC oracle must return 32 bytes (HMAC-SHA256)');
  }
  try {
    const publicKey = bytesToHex(schnorr.getPublicKey(candidate));
    return { privateKey: bytesToHex(candidate), publicKey };
  } catch {
    return null;
  }
}

/** Run the shared derivation rule against any MAC oracle. */
export async function deriveCustodialKey(mac: MacFn, s: KeySubject): Promise<DerivedNostrKey> {
  const base = custodialDerivationMessage(s);
  for (let i = 0; i < 1000; i++) {
    const key = keyFromMac(await mac(counterMessage(base, i)));
    if (key) return key;
  }
  throw new Error('failed to derive a valid Nostr key');
}

/** The same rule, without waiting — for a custody key held in this process. */
export function deriveCustodialKeySync(mac: SyncMacFn, s: KeySubject): DerivedNostrKey {
  const base = custodialDerivationMessage(s);
  for (let i = 0; i < 1000; i++) {
    const key = keyFromMac(mac(counterMessage(base, i)));
    if (key) return key;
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
  deriveKey(subject: KeySubject): Promise<DerivedNostrKey>;
  /**
   * The same key without waiting. Present only when the custody key is in
   * this process (the env secret); a KMS custody has none. For the few call
   * sites that cannot await — the bot's projection signer inside a
   * synchronous holosphere write. Everything else uses `deriveKey`.
   */
  deriveKeySync?(subject: KeySubject): DerivedNostrKey;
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
export function createMacCustody(opts: {
  kind: string;
  keyId: string;
  mac: MacFn;
  /** Set when `mac` answers at once (a local secret): enables `deriveKeySync`. */
  macSync?: SyncMacFn;
}): KeyCustody {
  if (!opts.kind || !opts.keyId) throw new Error('createMacCustody: kind and keyId are required');
  const macSync = opts.macSync;
  return {
    kind: opts.kind,
    keyId: opts.keyId,
    deriveKey: (s) => deriveCustodialKey(opts.mac, s),
    ...(macSync ? { deriveKeySync: (s: KeySubject) => deriveCustodialKeySync(macSync, s) } : {}),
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
  const mac: SyncMacFn = (m) => hmac(sha256, key, m);
  return createMacCustody({ kind: 'env-secret', keyId: opts.keyId || 'env:v1', mac, macSync: mac });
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
    ...(current.deriveKeySync ? { deriveKeySync: (s: KeySubject) => current.deriveKeySync!(s) } : {}),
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
  const derived = await Promise.all(prev.map((p) => p.deriveKey(subject)));
  const previous: KeyRotationPlan['previous'] = prev
    .map((p, i) => ({ keyId: p.keyId, publicKey: derived[i].publicKey }))
    .filter((k) => k.publicKey !== now.publicKey);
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
 *   KEY_CUSTODY                       env (default) | aws-kms | gcp-kms |
 *                                     signer (keys live in the NIP-46 signer:
 *                                     nothing is derived here → null)
 *   NOSTR_DERIVATION_SECRET           env adapter secret (generation label env:v1)
 *   KEY_CUSTODY_KMS_KEY_ID            AWS key id/ARN or GCP key-version name
 *   NOSTR_DERIVATION_SECRET_PREVIOUS  previous env secret(s), comma-separated,
 *                                     newest first — enables rotation plans
 *
 * KMS adapters need a client passed in `clients` (the server owns the SDK);
 * selecting one without a client throws so a misconfigured deploy fails loud.
 */
export function custodyFromEnv(env: EnvLike, clients: CustodyClients = {}): RotatingCustody | null {
  const kind = (env.KEY_CUSTODY || 'env').trim().toLowerCase();
  if (kind === 'signer') return null;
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
    KEY_CUSTODY_KMS_KEY_ID: env.SIGNER_KMS_KEY_ID,
    NOSTR_DERIVATION_SECRET_PREVIOUS: env.SIGNER_KEK_SECRET_PREVIOUS,
  };
  return buildCustody(mapped, clients, kind, 'SIGNER_', (env.SIGNER_KEK_KEY_ID || '').trim() || 'signer-env:v1');
}

function buildCustody(
  env: EnvLike,
  clients: CustodyClients,
  kind: string,
  label = '',
  envKeyId?: string,
): RotatingCustody | null {
  let current: KeyCustody | null = null;
  if (kind === 'env' || kind === 'env-secret') {
    const secret = (env.NOSTR_DERIVATION_SECRET || '').trim();
    if (secret) current = createSecretCustody({ secret, keyId: envKeyId });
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
