// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The tenant signer: one key per user subject, held envelope-encrypted; the
// NIP-46 request handler; and the control operations the web server calls
// (authorize a session's client key, revoke, suspend, rotate).
//
// Who may sign as whom is decided ONLY by client grants: a client pubkey is
// authorized for exactly one subject by the web server (after it verified
// the person's sign-in), must connect once with its single-use secret, and
// stops working when revoked, expired, or its subject is suspended.
//
// Holons ID adds ACCOUNTS: a row `account:<id>` holds the key and any number
// of sign-ins open it (`openAccount`, `linkSignIn`). An account's key may
// also leave for the person's own device, sealed to a client key that device
// made (`release`) — only where the deployment allows it; a tenant signer
// never hands a key out.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import {
  bunkerUrl,
  isAccountSubjectId,
  isPasskeySignIn,
  passkeySignIn,
  isSignerSubjectId,
  keyRotationTemplate,
  newAccountSubjectId,
  openAdoptedKey,
  parseSignerSubjectId,
  isSignerRole,
  isSignerSharedContext,
  sealReleasedKey,
  SEALED_KEY_PLAINTEXT,
  type AdoptedKey,
  type KeyCustody,
  type RotatingCustody,
  type SignerAccount,
  type SignerAuthorizeRequest,
  type SignerAuthorizeResponse,
  type SignerLinkResponse,
  type SignerOpenResponse,
  type SignerReleaseResponse,
  type SignerRevokeRequest,
  type SignerSignIn,
  type SignerUnlinkResponse,
} from '@holons/core/auth';
import { openSecret, rewrap, sealSecret } from './envelope.js';
import { createRateLimiter, DEFAULT_POLICY, kindAllowed, type SignerPolicy } from './policy.js';
import type { AuditEntry, ClientGrant, SignerStore, SubjectRecord, SubjectStatus } from './store.js';

const HEX64 = /^[0-9a-f]{64}$/;
/** NIP-46 method names are short snake_case words; anything else is not a request. */
const METHOD = /^[a-z0-9_]{1,32}$/;
/** Audit entries a minute from keys the signer does not know (they reach it through the relay unauthenticated). */
const STRANGER_AUDITS_PER_MINUTE = 60;
/** Denials a minute one known client may add to the audit log. */
const DENIAL_AUDITS_PER_MINUTE = 60;

/** A NIP-46 request (decrypted content of a kind-24133 event). */
export interface Nip46Request {
  id: string;
  method: string;
  params: string[];
}

export interface Nip46Response {
  id: string;
  result?: string;
  error?: string;
}

export interface SignerServiceOptions {
  store: SignerStore;
  /** Key-encryption custody (`signerCustodyFromEnv`): wraps every row's data key. */
  custody: RotatingCustody;
  /** The bunker's own key (SIGNER_NSEC); its pubkey is SIGNER_PUBKEY. */
  bunkerSecretKey: Uint8Array;
  /** Relays the bunker listens on (the tenant relay). */
  relays: string[];
  policy?: SignerPolicy;
  /**
   * Transitional lazy import: the FROZEN derivation custody
   * (`NOSTR_DERIVATION_SECRET`). When set, a subject seen for the first
   * time gets its existing derived key instead of a random one. Leave unset
   * once `holons-signer import` has run: the secret is then not needed.
   */
  importFrom?: KeyCustody | null;
  /**
   * Which sign-in providers `importFrom` answers for (`['telegram']`);
   * unset = every provider. Holons ID imports only the keys other Holons
   * surfaces already use for a person (the bot's Telegram key).
   */
  importProviders?: readonly string[] | null;
  /**
   * May a subject's key leave, sealed to a device's client key (`release`)?
   * Default false: a tenant signer never hands a key out.
   */
  allowRelease?: boolean;
  /** Milliseconds. */
  now?: () => number;
  /** How long an opened key stays in memory, ms (0 = open on every use). Default 5 min. */
  keyCacheTtlMs?: number;
}

export interface SignerService {
  readonly bunkerPubkey: string;
  readonly relays: readonly string[];
  ensureSubject(subject: string): Promise<{ pubkey: string; created: boolean; origin: SubjectRecord['origin'] }>;
  importSubject(subject: string, privateKeyHex: string): Promise<{ pubkey: string; status: 'imported' | 'unchanged' | 'conflict' }>;
  lookup(subject: string): Promise<{ pubkey: string; status: SubjectStatus } | null>;
  /** The subject a user pubkey belongs to (offboarding names a member by key). */
  subjectOf(pubkey: string): Promise<string | null>;
  authorize(req: SignerAuthorizeRequest): Promise<SignerAuthorizeResponse>;
  revoke(req: SignerRevokeRequest): Promise<{ revoked: number }>;
  setStatus(subject: string, status: SubjectStatus): Promise<{ ok: boolean; revoked: number }>;
  rotate(subject: string): Promise<{ from: string; to: string; proof: Event }>;
  /** The account a sign-in opens, or null. */
  resolveSignIn(signIn: string): Promise<SignerAccount | null>;
  /** The account whose own key is `pubkey`, if any. */
  accountOfKey(pubkey: string): Promise<SignerAccount | null>;
  /** Open the account of a sign-in, creating it (with the key brought, an imported one, or a new one). */
  openAccount(req: { signIn: string; key?: AdoptedKey }): Promise<SignerOpenResponse>;
  linkSignIn(account: string, signIn: string): Promise<SignerLinkResponse>;
  unlinkSignIn(account: string, signIn: string): Promise<SignerUnlinkResponse>;
  signIns(account: string): Promise<SignerSignIn[]>;
  /** The subject's key, sealed to a device's client key. Refused unless `allowRelease`. */
  release(req: { subject: string; clientPubkey: string }): Promise<SignerReleaseResponse>;
  handle(clientPubkey: string, req: unknown): Promise<Nip46Response | null>;
  readAudit(opts?: { subject?: string; limit?: number }): Promise<AuditEntry[]>;
  /**
   * A key the web may hold (`SIGNER_SHARED_CONTEXTS`: the chat sign-in
   * secrets), from the derivation secret. Refused without the secret.
   */
  sharedKey(context: string): Promise<string>;
}

const sha256hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

function assertSubject(subject: string): void {
  if (!isSignerSubjectId(subject)) throw new Error(`signer: not a subject id: ${String(subject).slice(0, 80)}`);
}

/**
 * A sign-in names what a provider vouched for, or the key a passkey derives
 * (`passkey:<pubkey>`, core passkey-signin.ts); an account id is never one.
 */
function assertSignIn(signIn: string): void {
  if (typeof signIn !== 'string' || signIn.length > 512 || !(parseSignerSubjectId(signIn) || isPasskeySignIn(signIn))) {
    throw new Error('signer: not a sign-in id (telegram:/email:/oidc:/passkey:)');
  }
}

export function createSignerService(opts: SignerServiceOptions): SignerService {
  const { store, custody } = opts;
  const policy = { ...DEFAULT_POLICY, ...(opts.policy ?? {}) };
  const now = opts.now ?? Date.now;
  const nowS = () => Math.floor(now() / 1000);
  const bunkerPubkey = getPublicKey(opts.bunkerSecretKey);
  const relays = [...opts.relays];
  const cacheTtl = opts.keyCacheTtlMs ?? 300_000;
  const keyCache = new Map<string, { sk: Uint8Array; until: number }>();
  const perClient = createRateLimiter(policy.perClientPerMinute, now);
  const perSubject = createRateLimiter(policy.perSubjectPerMinute, now);
  // Denials are audited too, but nobody may grow the log at will: a stranger
  // (any key can send kind 24133 to the signer) or a client spamming refusals.
  const strangerAudits = createRateLimiter(STRANGER_AUDITS_PER_MINUTE, now);
  const denialAudits = createRateLimiter(DENIAL_AUDITS_PER_MINUTE, now);
  const creating = new Map<string, Promise<{ pubkey: string; created: boolean; origin: SubjectRecord['origin'] }>>();
  // Opening an account and (un)linking its sign-ins read, decide and write:
  // one at a time, so two first sign-ins cannot both create.
  let accountsQueue: Promise<unknown> = Promise.resolve();
  const serially = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = accountsQueue.then(fn, fn);
    accountsQueue = run.catch(() => {});
    return run;
  };
  const importProviders = opts.importProviders?.length ? new Set(opts.importProviders) : null;
  /** The derived (legacy) key of a sign-in, when this deployment imports its provider. */
  async function importedKey(signIn: string): Promise<Uint8Array | null> {
    const parsed = parseSignerSubjectId(signIn);
    if (!opts.importFrom || !parsed) return null;
    if (importProviders && !importProviders.has(parsed.provider)) return null;
    return hexToBytes((await opts.importFrom.deriveKey(parsed)).privateKey);
  }

  const audit = (e: Omit<Parameters<SignerStore['appendAudit']>[0], 'at'>) => store.appendAudit({ at: nowS(), ...e });

  function forget(subject: string) {
    const hit = keyCache.get(subject);
    if (hit) hit.sk.fill(0);
    keyCache.delete(subject);
  }

  async function secretOf(rec: SubjectRecord): Promise<Uint8Array> {
    const hit = keyCache.get(rec.subject);
    if (hit && hit.until > now()) return hit.sk;
    forget(rec.subject);
    const sk = await openSecret(custody, rec.subject, rec.sealed);
    if (getPublicKey(sk) !== rec.pubkey) throw new Error('signer: sealed key does not match the row pubkey');
    // Lazy KEK rotation: a row wrapped by an older generation is re-wrapped now.
    const re = await rewrap(custody, rec.subject, rec.sealed);
    if (re) await store.putSubject({ ...rec, sealed: re });
    if (cacheTtl > 0) keyCache.set(rec.subject, { sk, until: now() + cacheTtl });
    return sk;
  }

  async function withSecret<T>(rec: SubjectRecord, fn: (sk: Uint8Array) => T): Promise<T> {
    const sk = await secretOf(rec);
    try {
      return fn(sk);
    } finally {
      if (cacheTtl <= 0) sk.fill(0);
    }
  }

  async function create(subject: string): Promise<{ pubkey: string; created: boolean; origin: SubjectRecord['origin'] }> {
    const existing = await store.getSubject(subject);
    if (existing) return { pubkey: existing.pubkey, created: false, origin: existing.origin };
    // An account is born of a sign-in (`openAccount`), never of its own id.
    if (isAccountSubjectId(subject)) throw new Error('signer: unknown account');
    let origin: SubjectRecord['origin'] = 'random';
    let sk = await importedKey(subject);
    if (sk) origin = 'imported';
    else sk = generateSecretKey();
    try {
      const pubkey = getPublicKey(sk);
      const sealed = await sealSecret(custody, subject, sk);
      await store.putSubject({ subject, pubkey, sealed, origin, status: 'active', createdAt: nowS() });
      await audit({ subject, client: '', method: 'create', outcome: 'ok', reason: origin });
      return { pubkey, created: true, origin };
    } finally {
      sk.fill(0);
    }
  }

  async function ensureSubject(subject: string) {
    assertSubject(subject);
    let p = creating.get(subject);
    if (!p) {
      p = create(subject).finally(() => creating.delete(subject));
      creating.set(subject, p);
    }
    return p;
  }

  async function importSubject(subject: string, privateKeyHex: string) {
    assertSubject(subject);
    const hex = String(privateKeyHex).toLowerCase();
    if (!HEX64.test(hex)) throw new Error('signer: import needs a 64-hex secret key');
    const sk = hexToBytes(hex);
    try {
      const pubkey = getPublicKey(sk);
      const existing = await store.getSubject(subject);
      if (existing) return { pubkey: existing.pubkey, status: existing.pubkey === pubkey ? ('unchanged' as const) : ('conflict' as const) };
      const sealed = await sealSecret(custody, subject, sk);
      await store.putSubject({ subject, pubkey, sealed, origin: 'imported', status: 'active', createdAt: nowS() });
      await audit({ subject, client: '', method: 'import', outcome: 'ok' });
      return { pubkey, status: 'imported' as const };
    } finally {
      sk.fill(0);
    }
  }

  async function lookup(subject: string) {
    const rec = await store.getSubject(subject);
    return rec ? { pubkey: rec.pubkey, status: rec.status } : null;
  }

  async function authorize(req: SignerAuthorizeRequest): Promise<SignerAuthorizeResponse> {
    const client = String(req?.clientPubkey ?? '').toLowerCase();
    if (!HEX64.test(client)) throw new Error('signer: clientPubkey must be 64-hex');
    if (client === bunkerPubkey) throw new Error('signer: the bunker key cannot be a client');
    const { pubkey } = await ensureSubject(req.subject);
    if (client === pubkey) throw new Error('signer: a client key must not be the user key');
    const rec = (await store.getSubject(req.subject))!;
    if (rec.status !== 'active') throw new Error('signer: this subject is suspended');
    const prior = await store.getClient(client);
    if (prior && prior.subject !== req.subject) throw new Error('signer: this client key belongs to another subject');
    const role = isSignerRole(req.role) ? req.role : 'member';
    const cap = nowS() + policy.maxClientTtlS;
    const expiresAt = Math.min(Number.isFinite(req.expiresAt) && req.expiresAt! > nowS() ? req.expiresAt! : cap, cap);
    const secret = randomBytes(16).toString('hex');
    const grant: ClientGrant = {
      clientPubkey: client,
      subject: req.subject,
      role,
      secretHash: sha256hex(secret),
      connectedAt: null,
      createdAt: nowS(),
      expiresAt,
      revokedAt: null,
      ...(req.sessionId ? { sessionId: String(req.sessionId).slice(0, 128) } : {}),
    };
    await store.putClient(grant);
    await audit({ subject: req.subject, client, method: 'authorize', outcome: 'ok', reason: role });
    return { pubkey, bunker: bunkerUrl({ pubkey: bunkerPubkey, relays, secret }), expiresAt };
  }

  async function revokeGrant(g: ClientGrant, why: string): Promise<boolean> {
    if (g.revokedAt) return false;
    await store.putClient({ ...g, revokedAt: nowS() });
    await audit({ subject: g.subject, client: g.clientPubkey, method: 'revoke', outcome: 'ok', reason: why });
    return true;
  }

  async function revoke(req: SignerRevokeRequest) {
    assertSubject(req.subject);
    let revoked = 0;
    if (req.all) {
      for (const g of await store.listClients(req.subject)) if (await revokeGrant(g, 'all')) revoked++;
      forget(req.subject);
    } else if (req.clientPubkey) {
      const g = await store.getClient(String(req.clientPubkey).toLowerCase());
      // A web server may only revoke a client of the subject it names.
      if (g && g.subject === req.subject && (await revokeGrant(g, 'session'))) revoked++;
    }
    return { revoked };
  }

  async function setStatus(subject: string, status: SubjectStatus) {
    assertSubject(subject);
    const rec = await store.getSubject(subject);
    if (!rec) return { ok: false, revoked: 0 };
    await store.putSubject({ ...rec, status });
    await audit({ subject, client: '', method: status === 'suspended' ? 'suspend' : 'resume', outcome: 'ok' });
    let revoked = 0;
    if (status === 'suspended') revoked = (await revoke({ subject, all: true })).revoked;
    return { ok: true, revoked };
  }

  async function rotate(subject: string) {
    assertSubject(subject);
    const rec = await store.getSubject(subject);
    if (!rec) throw new Error('signer: unknown subject');
    const nextSk = generateSecretKey();
    try {
      const to = getPublicKey(nextSk);
      const proof = await withSecret(rec, (oldSk) => finalizeEvent(keyRotationTemplate({ newPubkey: to, now: nowS() }), oldSk));
      const sealed = await sealSecret(custody, subject, nextSk);
      const previous = [{ pubkey: rec.pubkey, sealed: rec.sealed, retiredAt: nowS() }, ...(rec.previous ?? [])];
      await store.putSubject({ ...rec, pubkey: to, sealed, origin: 'random', previous });
      forget(subject);
      // Sessions were authorized for the old pubkey: they sign in again.
      await revoke({ subject, all: true });
      // So do passkeys. One was added on the old key's word alone, and a key
      // is changed because someone else may hold it: a passkey they added
      // must not go on opening the new one. The person adds theirs again.
      if (isAccountSubjectId(subject)) {
        for (const s of await store.listSignIns(subject)) {
          if (!isPasskeySignIn(s.signIn)) continue;
          await store.deleteSignIn(s.signIn);
          await audit({ subject, client: '', method: 'unlink', outcome: 'ok', reason: 'passkey (key changed)' });
        }
      }
      await audit({ subject, client: '', method: 'rotate', outcome: 'ok', eventId: proof.id });
      return { from: rec.pubkey, to, proof };
    } finally {
      nextSk.fill(0);
    }
  }

  // ── Accounts ────────────────────────────────────────────────────────────

  async function resolveSignIn(signIn: string): Promise<SignerAccount | null> {
    assertSignIn(signIn);
    const link = await store.getSignIn(signIn);
    const rec = link ? await store.getSubject(link.account) : null;
    return rec ? { account: rec.subject, pubkey: rec.pubkey, status: rec.status } : null;
  }

  async function accountOfKey(pubkey: string): Promise<SignerAccount | null> {
    const key = String(pubkey ?? '').toLowerCase();
    if (!HEX64.test(key)) return null;
    const rec = await store.getSubjectByPubkey(key);
    return rec && isAccountSubjectId(rec.subject) ? { account: rec.subject, pubkey: rec.pubkey, status: rec.status } : null;
  }

  async function openAccount(req: { signIn: string; key?: AdoptedKey }): Promise<SignerOpenResponse> {
    const signIn = String(req?.signIn ?? '');
    assertSignIn(signIn);
    // A passkey is added to an account that exists; it never starts one
    // (its own key would then be a second identity of the same passkey).
    if (isPasskeySignIn(signIn) && !(await store.getSignIn(signIn))) {
      throw new Error('signer: a passkey is linked to an account, it does not open one');
    }
    return serially(async (): Promise<SignerOpenResponse> => {
      const have = await resolveSignIn(signIn);
      if (have) {
        // The person brought a key, but this sign-in already opens another.
        if (req.key && String(req.key.pubkey ?? '').toLowerCase() !== have.pubkey) return { ok: false, reason: 'exists' };
        return { ok: true, account: have.account, pubkey: have.pubkey, created: false };
      }
      let sk: Uint8Array | null = null;
      let origin: SubjectRecord['origin'] = 'random';
      try {
        if (req.key) {
          const hex = openAdoptedKey(req.key, opts.bunkerSecretKey);
          if (!hex) return { ok: false, reason: 'bad-key' };
          sk = hexToBytes(hex);
          origin = 'adopted';
        } else {
          sk = await importedKey(signIn);
          if (sk) origin = 'imported';
          else sk = generateSecretKey();
        }
        const pubkey = getPublicKey(sk);
        if (pubkey === bunkerPubkey) return { ok: false, reason: 'bad-key' };
        // One key, one row: a key another row holds is that row's alone.
        if (await store.getSubjectByPubkey(pubkey)) return { ok: false, reason: 'key-taken' };
        // Nor a key that is a passkey of some account: it would open two.
        if (await store.getSignIn(passkeySignIn(pubkey))) return { ok: false, reason: 'key-taken' };
        let account = newAccountSubjectId();
        while (await store.getSubject(account)) account = newAccountSubjectId();
        const sealed = await sealSecret(custody, account, sk);
        await store.putSubject({ subject: account, pubkey, sealed, origin, status: 'active', createdAt: nowS() });
        await store.putSignIn({ signIn, account, linkedAt: nowS() });
        await audit({ subject: account, client: '', method: 'create', outcome: 'ok', reason: origin });
        await audit({ subject: account, client: '', method: 'link', outcome: 'ok', reason: signInKind(signIn) });
        return { ok: true, account, pubkey, created: true };
      } finally {
        sk?.fill(0);
      }
    });
  }

  /** What an audit line says of a sign-in: its provider, never the address or id. */
  const signInKind = (signIn: string) => parseSignerSubjectId(signIn)?.provider ?? (isPasskeySignIn(signIn) ? 'passkey' : 'unknown');

  async function linkSignIn(account: string, signIn: string): Promise<SignerLinkResponse> {
    assertSignIn(signIn);
    return serially(async (): Promise<SignerLinkResponse> => {
      if (!isAccountSubjectId(account) || !(await store.getSubject(account))) return { ok: false, reason: 'unknown-account' };
      const have = await store.getSignIn(signIn);
      if (have) return have.account === account ? { ok: true } : { ok: false, reason: 'taken' };
      await store.putSignIn({ signIn, account, linkedAt: nowS() });
      await audit({ subject: account, client: '', method: 'link', outcome: 'ok', reason: signInKind(signIn) });
      return { ok: true };
    });
  }

  async function unlinkSignIn(account: string, signIn: string): Promise<SignerUnlinkResponse> {
    assertSignIn(signIn);
    return serially(async (): Promise<SignerUnlinkResponse> => {
      const all = isAccountSubjectId(account) ? await store.listSignIns(account) : [];
      if (!all.some((s) => s.signIn === signIn)) return { ok: false, reason: 'not-linked' };
      if (all.length <= 1) return { ok: false, reason: 'last' };
      await store.deleteSignIn(signIn);
      await audit({ subject: account, client: '', method: 'unlink', outcome: 'ok', reason: signInKind(signIn) });
      return { ok: true };
    });
  }

  async function signIns(account: string): Promise<SignerSignIn[]> {
    if (!isAccountSubjectId(account)) return [];
    return (await store.listSignIns(account)).map((s) => ({ signIn: s.signIn, linkedAt: s.linkedAt }));
  }

  async function release(req: { subject: string; clientPubkey: string }): Promise<SignerReleaseResponse> {
    const subject = String(req?.subject ?? '');
    assertSubject(subject);
    const client = String(req?.clientPubkey ?? '').toLowerCase();
    const refuse = async (why: string): Promise<never> => {
      await audit({ subject, client: HEX64.test(client) ? client : '', method: 'release', outcome: 'denied', reason: why });
      throw new Error(`signer: ${why}`);
    };
    if (!opts.allowRelease) return refuse('this signer does not release keys');
    if (!HEX64.test(client)) throw new Error('signer: clientPubkey must be 64-hex');
    const rec = await store.getSubject(subject);
    if (!rec) throw new Error('signer: unknown subject');
    if (rec.status !== 'active') return refuse('this subject is suspended');
    if (client === bunkerPubkey || client === rec.pubkey) return refuse('a key is released to a device key, not to itself or the signer');
    if (!perSubject.take(subject)) return refuse('rate limited');
    const sealed = await withSecret(rec, (sk) => sealReleasedKey(sk, client));
    await audit({ subject, client, method: 'release', outcome: 'ok' });
    return { pubkey: rec.pubkey, sealed };
  }

  function parseRequest(raw: unknown): Nip46Request | null {
    const r = raw as Partial<Nip46Request> | null;
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || r.id.length > 128) return null;
    if (typeof r.method !== 'string' || !METHOD.test(r.method)) return null;
    if (!Array.isArray(r.params) || !r.params.every((p) => typeof p === 'string')) return null;
    return { id: r.id, method: r.method, params: r.params };
  }

  async function handle(clientPubkey: string, raw: unknown): Promise<Nip46Response | null> {
    const req = parseRequest(raw);
    if (!req) return null;
    const client = String(clientPubkey).toLowerCase();
    const fail = async (error: string, subject = '', kind?: number): Promise<Nip46Response> => {
      if (denialAudits.take(client)) {
        await audit({ subject, client, method: req.method, ...(Number.isInteger(kind) ? { kind } : {}), outcome: 'denied', reason: error.slice(0, 200) });
      }
      return { id: req.id, error };
    };
    const grant = await store.getClient(client);
    if (!grant) {
      // A key the signer never authorized: answered (and audited) within a
      // shared budget, then dropped without an answer.
      if (!strangerAudits.take('*')) return null;
      return fail('unauthorized client');
    }
    const subject = grant.subject;
    if (grant.revokedAt) return fail('client revoked', subject);
    if (grant.expiresAt <= nowS()) return fail('client expired', subject);
    const rec = await store.getSubject(subject);
    if (!rec || rec.status !== 'active') return fail('subject suspended', subject);

    if (req.method === 'connect') {
      if (req.params[0] && req.params[0].toLowerCase() !== bunkerPubkey) return fail('wrong remote signer', subject);
      // NIP-46: a secret is single-use; a later attempt that reuses it is ignored.
      if (grant.connectedAt) return fail('secret already used', subject);
      if (!sameHash(sha256hex(req.params[1] ?? ''), grant.secretHash)) return fail('invalid secret', subject);
      await store.putClient({ ...grant, connectedAt: nowS() });
      await audit({ subject, client, method: 'connect', outcome: 'ok' });
      return { id: req.id, result: 'ack' };
    }
    if (!grant.connectedAt) return fail('not connected', subject);

    switch (req.method) {
      case 'ping':
        return { id: req.id, result: 'pong' };
      case 'get_public_key':
        return { id: req.id, result: rec.pubkey };
      case 'switch_relays':
        return { id: req.id, result: JSON.stringify(relays) };
      case 'logout':
        await revokeGrant(grant, 'logout');
        return { id: req.id, result: 'ack' };
      case 'nip04_encrypt':
      case 'nip04_decrypt':
        return fail('nip04 is not supported; use nip44', subject);
      case 'sign_event': {
        let t: { kind?: unknown; created_at?: unknown; tags?: unknown; content?: unknown; pubkey?: unknown };
        try {
          t = JSON.parse(req.params[0] ?? '');
        } catch {
          return fail('malformed event', subject);
        }
        const kind = Number(t?.kind);
        if (!kindAllowed(policy, grant.role, kind)) return fail(`kind ${Number.isInteger(kind) ? kind : 'invalid'} not allowed for ${grant.role}`, subject, kind);
        if (t.pubkey !== undefined && String(t.pubkey).toLowerCase() !== rec.pubkey) return fail('pubkey mismatch', subject, kind);
        const tags = Array.isArray(t.tags) && t.tags.every((x) => Array.isArray(x) && x.every((y) => typeof y === 'string')) ? (t.tags as string[][]) : null;
        if (!tags || typeof t.content !== 'string' || !Number.isInteger(Number(t.created_at))) return fail('malformed event', subject, kind);
        if (!perClient.take(client) || !perSubject.take(subject)) return fail('rate limited', subject, kind);
        const event = await withSecret(rec, (sk) => finalizeEvent({ kind, created_at: Number(t.created_at), tags, content: t.content as string }, sk));
        await audit({ subject, client, method: 'sign_event', kind, eventId: event.id, outcome: 'ok' });
        return { id: req.id, result: JSON.stringify(event) };
      }
      case 'nip44_encrypt':
      case 'nip44_decrypt': {
        const peer = String(req.params[0] ?? '').toLowerCase();
        if (!HEX64.test(peer) || typeof req.params[1] !== 'string') return fail('malformed params', subject);
        if (!perClient.take(client) || !perSubject.take(subject)) return fail('rate limited', subject);
        try {
          const out = await withSecret(rec, (sk) => {
            const conv = nip44.utils.getConversationKey(sk, peer);
            return req.method === 'nip44_encrypt' ? nip44.encrypt(req.params[1], conv) : nip44.decrypt(req.params[1], conv);
          });
          // A key in transit is never an answer. Sealed keys are not
          // addressed from the key they carry, so this should not open one;
          // if anything ever does decrypt to one, it stays here.
          if (req.method === 'nip44_decrypt' && out.startsWith(SEALED_KEY_PLAINTEXT)) {
            await audit({ subject, client, method: req.method, outcome: 'denied', reason: 'sealed key' });
            return { id: req.id, error: `${req.method} failed` };
          }
          await audit({ subject, client, method: req.method, outcome: 'ok' });
          return { id: req.id, result: out };
        } catch {
          await audit({ subject, client, method: req.method, outcome: 'error', reason: 'crypto failure' });
          return { id: req.id, error: `${req.method} failed` };
        }
      }
      default:
        return fail(`unsupported method ${req.method}`, subject);
    }
  }

  return {
    bunkerPubkey,
    relays,
    ensureSubject,
    importSubject,
    lookup,
    subjectOf: async (pubkey) => (await store.getSubjectByPubkey(String(pubkey).toLowerCase()))?.subject ?? null,
    authorize,
    revoke,
    setStatus,
    rotate,
    resolveSignIn,
    accountOfKey,
    openAccount,
    linkSignIn,
    unlinkSignIn,
    signIns,
    release,
    handle,
    readAudit: (o) => store.readAudit(o),
    async sharedKey(context) {
      if (!isSignerSharedContext(context)) throw new Error('signer: that key is not shared');
      if (!opts.importFrom) throw new Error('signer: no derivation secret here (SIGNER_LAZY_IMPORT is off)');
      return bytesToHex(await opts.importFrom.wrappingKey(context));
    },
  };
}

/** Hex of a fresh bunker key (`holons-signer keygen`). */
export function newBunkerKeyHex(): string {
  return bytesToHex(generateSecretKey());
}
