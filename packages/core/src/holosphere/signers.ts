// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Nostr signing behind holosphere: UIs receive sign functions, never keys.
//
// Rule 4 (one Holosphere factory / identity-aware I/O through
// `@holons/core/holosphere`) extends to Nostr signing. A `NostrSigner` wraps a
// derived or user-held key so relay clients and codecs can sign as a member,
// as the identity provider, or as a browser-held identity without the private
// key ever crossing a module boundary.

import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { parseBunkerUrl, type BunkerPointerLike } from '../auth/signer.js';
import type { KeyCustody, ServiceKeyName } from '../auth/custody.js';
import { createCustodyKeys } from '../auth/custody-keys.js';
import type { DerivedNostrKey } from '../auth/derive.js';

/** The unsigned shape every builder in core produces. */
export interface SignableTemplate {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

/** An identity that can sign events. The key stays inside the closure. */
export interface NostrSigner {
  /** 64-char hex x-only pubkey the signatures verify against. */
  readonly pubkey: string;
  sign(template: SignableTemplate): Event;
}

/**
 * Either kind of signer: a key in this process (`sign`, synchronous) or a
 * remote one (`signEvent`: NIP-46, a browser extension). Functions that may
 * run on either take this and sign through `signWith`.
 */
export type AnySigner = NostrSigner | RemoteSigner;

/** Sign `t` with whichever kind of signer this is. */
export async function signWith(signer: AnySigner, t: SignableTemplate): Promise<Event> {
  return 'sign' in signer ? signer.sign(t) : ((await signer.signEvent(t)) as Event);
}

/** Wrap a caller-held 64-hex secret key (kiosk nsec/wallet login, tests). */
export function signerFromSecretKey(hex: string): NostrSigner {
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error('signerFromSecretKey: expected a 64-char hex secret key');
  }
  const sk = hexToBytes(hex.toLowerCase());
  return {
    pubkey: getPublicKey(sk),
    sign: (template) => finalizeEvent(template, sk),
  };
}

/**
 * An identity whose key lives elsewhere — the tenant's NIP-46 signer in the
 * org edition. Everything is async; `pubkey` is known up front. HoloSphere
 * takes one as `signer` (createHoloSphere) in place of `privateKey`, and the
 * vault/grant (NIP-44) paths run through `nip44Encrypt`/`nip44Decrypt`.
 */
export interface RemoteSigner {
  readonly pubkey: string;
  signEvent(template: SignableTemplate): Promise<Event>;
  nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string>;
  nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string>;
  /** Close the transport (a bunker's relay subscription). */
  close?(): Promise<void>;
}

/** A RemoteSigner over a local key — tests, dev tools, and the same shape for both paths. */
export function remoteSignerFromSecretKey(hex: string | Uint8Array): RemoteSigner {
  const sk = typeof hex === 'string' ? hexToBytes(hex.toLowerCase()) : hex;
  const pubkey = getPublicKey(sk);
  const conv = (peer: string) => nip44.utils.getConversationKey(sk, peer);
  return {
    pubkey,
    signEvent: async (t) => finalizeEvent(t, sk),
    nip44Encrypt: async (peer, pt) => nip44.encrypt(pt, conv(peer)),
    nip44Decrypt: async (peer, ct) => nip44.decrypt(ct, conv(peer)),
  };
}

/** The slice of nostr-tools' `BunkerSigner` we use (structural, for tests). */
export interface BunkerClientLike {
  connect(): Promise<void>;
  getPublicKey(): Promise<string>;
  signEvent(t: SignableTemplate): Promise<Event>;
  nip44Encrypt(peer: string, pt: string): Promise<string>;
  nip44Decrypt(peer: string, ct: string): Promise<string>;
  close(): Promise<void>;
}

/**
 * A remote signer's answer is only taken when it verifies and is signed by
 * the key this session acts as: a signer that answers for someone else, or
 * with a bad signature, is refused here rather than at the relays.
 */
function checkedSign(pubkey: string, sign: (t: SignableTemplate) => Promise<Event>) {
  return async (t: SignableTemplate): Promise<Event> => {
    const ev = await sign({ kind: t.kind, created_at: t.created_at, tags: t.tags, content: t.content });
    if (!ev || ev.pubkey?.toLowerCase() !== pubkey || !verifyEvent(ev)) {
      throw new Error('remote signer: the signature does not verify for this key');
    }
    return ev;
  };
}

export interface BunkerConnectOptions {
  /** `bunker://<signer>?relay=…&secret=…`, as the web server's authorize call returns it. */
  bunker: string | BunkerPointerLike;
  /** The session's client key (generated in the browser, never the user's key). */
  clientSecretKey?: Uint8Array;
  /** Skip `connect` (a client key that already connected, e.g. after a reload). */
  connected?: boolean;
  /** Expected user pubkey (from the session): a signer answering for another key is refused. */
  expectPubkey?: string;
  /** Build the NIP-46 client — defaults to nostr-tools `BunkerSigner.fromBunker`. */
  createClient?: (clientSecretKey: Uint8Array, bp: BunkerPointerLike) => BunkerClientLike | Promise<BunkerClientLike>;
}

/**
 * Connect to the tenant signer over NIP-46 and return it as a RemoteSigner.
 * The browser holds only `clientSecretKey`, which the signer authorized for
 * this session and revokes on logout.
 */
export async function remoteSignerFromBunker(opts: BunkerConnectOptions): Promise<RemoteSigner & { clientSecretKey: Uint8Array }> {
  const bp = typeof opts.bunker === 'string' ? parseBunkerUrl(opts.bunker) : opts.bunker;
  if (!bp) throw new Error('remoteSignerFromBunker: not a bunker:// URL');
  const clientSecretKey = opts.clientSecretKey ?? generateSecretKey();
  const client = opts.createClient
    ? await opts.createClient(clientSecretKey, bp)
    : await (async () => {
        const { BunkerSigner } = await import('nostr-tools/nip46');
        return BunkerSigner.fromBunker(clientSecretKey, { pubkey: bp.pubkey, relays: bp.relays, secret: bp.secret }) as unknown as BunkerClientLike;
      })();
  if (!opts.connected) await client.connect();
  const pubkey = (await client.getPublicKey()).toLowerCase();
  if (opts.expectPubkey && opts.expectPubkey.toLowerCase() !== pubkey) {
    await client.close().catch(() => {});
    throw new Error('remoteSignerFromBunker: the signer answers for a different key than this session');
  }
  return {
    pubkey,
    clientSecretKey,
    signEvent: checkedSign(pubkey, (t) => client.signEvent(t)),
    nip44Encrypt: (peer, pt) => client.nip44Encrypt(peer, pt),
    nip44Decrypt: (peer, ct) => client.nip44Decrypt(peer, ct),
    close: () => client.close(),
  };
}

export interface NostrConnectOptions {
  /** Relays this client listens on; the user's signer app answers there. */
  relays: string[];
  /** The client key the signer app will authorize (default: a fresh one). */
  clientSecretKey?: Uint8Array;
  /** The connection secret the signer app must echo (default: random). */
  secret?: string;
  /** Shown by the signer app: who is asking. */
  name?: string;
  url?: string;
  /** NIP-46 permissions to request, e.g. `sign_event:30078`, `nip44_encrypt`. */
  perms?: string[];
  /** Give up after this many ms, or when the signal aborts. Default 10 minutes. */
  maxWait?: number | AbortSignal;
  /** Build the NIP-46 client: defaults to nostr-tools `BunkerSigner.fromURI`. */
  createClient?: (
    clientSecretKey: Uint8Array,
    uri: string,
    maxWait: number | AbortSignal,
  ) => Promise<BunkerClientLike & { bp: BunkerPointerLike }>;
}

export interface NostrConnectSession {
  /** `nostrconnect://…`: show it as a link or a QR code for the user's signer app. */
  uri: string;
  clientSecretKey: Uint8Array;
  /**
   * Resolves once a signer app accepted the URI. `bunker` is where to reach
   * it again (`remoteSignerFromBunker({ bunker, clientSecretKey, connected: true })`).
   */
  connected: Promise<RemoteSigner & { clientSecretKey: Uint8Array; bunker: BunkerPointerLike; close: () => Promise<void> }>;
}

/**
 * The other direction of NIP-46: instead of a `bunker://` URL from a server,
 * this client publishes a `nostrconnect://` URI and waits for whichever signer
 * the user holds (nsec.app, Amber, a tenant signer) to answer it. The user's
 * key stays in their signer.
 */
export function remoteSignerFromNostrConnect(opts: NostrConnectOptions): NostrConnectSession {
  if (!opts.relays?.length) throw new Error('remoteSignerFromNostrConnect: at least one relay is required');
  const clientSecretKey = opts.clientSecretKey ?? generateSecretKey();
  const secret = opts.secret ?? bytesToHex(generateSecretKey()).slice(0, 32);
  const q = new URLSearchParams();
  for (const r of opts.relays) q.append('relay', r);
  q.set('secret', secret);
  if (opts.perms?.length) q.set('perms', opts.perms.join(','));
  if (opts.name) q.set('name', opts.name);
  if (opts.url) q.set('url', opts.url);
  const uri = `nostrconnect://${getPublicKey(clientSecretKey)}?${q.toString()}`;
  const maxWait = opts.maxWait ?? 10 * 60_000;
  const connected = (async () => {
    const client = opts.createClient
      ? await opts.createClient(clientSecretKey, uri, maxWait)
      : await (async () => {
          const { BunkerSigner } = await import('nostr-tools/nip46');
          return (await BunkerSigner.fromURI(clientSecretKey, uri, {}, maxWait)) as unknown as BunkerClientLike & { bp: BunkerPointerLike };
        })();
    const pubkey = (await client.getPublicKey()).toLowerCase();
    return {
      pubkey,
      clientSecretKey,
      bunker: { pubkey: client.bp.pubkey, relays: client.bp.relays?.length ? client.bp.relays : opts.relays, secret: null },
      signEvent: checkedSign(pubkey, (t) => client.signEvent(t)),
      nip44Encrypt: (peer: string, pt: string) => client.nip44Encrypt(peer, pt),
      nip44Decrypt: (peer: string, ct: string) => client.nip44Decrypt(peer, ct),
      close: () => client.close(),
    };
  })();
  return { uri, clientSecretKey, connected };
}

/**
 * Signers for every identity a server-side surface can act as: each member's
 * custodial key and the two service keys — the identity provider (kind-31926
 * author) and the shift coordinator (kind-31923 author).
 *
 * The keys come from the deployment's `KeyCustody` (env secret or a KMS — see
 * `@holons/core/auth` `custodyFromEnv`), so resolving one is async; the
 * `NostrSigner` it resolves to signs synchronously. Each key is asked for
 * once per context.
 *
 * Every method resolves to null when there is no custody — callers treat
 * that as "signing unavailable", the same degradation the projection layer
 * uses. A custody that FAILS (a KMS outage) rejects instead: "no key" and
 * "could not reach the key" must not look alike, or a member-signed entry
 * would silently become one the holon key signs on their behalf.
 */
export interface IdentityContext {
  memberSigner(telegramId: string | number): Promise<NostrSigner | null>;
  memberPubkey(telegramId: string | number): Promise<string | null>;
  providerSigner(): Promise<NostrSigner | null>;
  providerPubkey(): Promise<string | null>;
  /** The shift coordinator (kind-31923 author) this deployment publishes as. */
  coordinatorSigner(): Promise<NostrSigner | null>;
  coordinatorPubkey(): Promise<string | null>;
}

export function createIdentityContext(opts: { custody?: KeyCustody | null } = {}): IdentityContext {
  const keys = opts.custody ? createCustodyKeys(opts.custody) : null;
  // One signer per identity, so `memberSigner(7) === memberSigner('7')`.
  // A rejected lookup is dropped (and `keys` forgets it too): the next call
  // asks the custody again.
  const signers = new Map<string, Promise<NostrSigner>>();

  function signerFor(label: string, derive: () => Promise<DerivedNostrKey>): Promise<NostrSigner> {
    let signer = signers.get(label);
    if (!signer) {
      signer = derive().then((key) => signerFromSecretKey(key.privateKey));
      signers.set(label, signer);
      signer.catch(() => {
        if (signers.get(label) === signer) signers.delete(label);
      });
    }
    return signer;
  }

  async function memberSigner(telegramId: string | number): Promise<NostrSigner | null> {
    const id = telegramId === null || telegramId === undefined ? '' : String(telegramId);
    if (!keys || !id.trim()) return null;
    return signerFor(`member:${id}`, () => keys.memberKey(id));
  }

  async function serviceSigner(name: ServiceKeyName): Promise<NostrSigner | null> {
    if (!keys) return null;
    return signerFor(`service:${name}`, () => keys.serviceKey(name));
  }

  const providerSigner = () => serviceSigner('identity-provider');
  const coordinatorSigner = () => serviceSigner('shift-coordinator');

  return {
    memberSigner,
    memberPubkey: async (telegramId) => (await memberSigner(telegramId))?.pubkey ?? null,
    providerSigner,
    providerPubkey: async () => (await providerSigner())?.pubkey ?? null,
    coordinatorSigner,
    coordinatorPubkey: async () => (await coordinatorSigner())?.pubkey ?? null,
  };
}
