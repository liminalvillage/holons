// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Where the signer keeps its rows. Four tables:
//
//   subjects  one row per user subject: pubkey + the envelope-sealed key
//             (and the keys it rotated away from, still sealed)
//   signins   (Holons ID) which account a sign-in opens: many sign-ins, one
//             `account:<id>` subject. A tenant signer has none: there a
//             sign-in IS the subject.
//   clients   one row per authorized NIP-46 client key: whose it is, its
//             role, a hash of its single-use connect secret, expiry, revocation
//   audit     append-only, hash-chained: who signed what kind when (no content)
//
// `SignerStore` is the interface; this file ships a memory adapter (tests,
// embedded dev) and a JSON-file adapter for a single node. A database
// adapter implements the same interface; the schema is in README.md.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SealedSecret } from './envelope.js';

export type SubjectStatus = 'active' | 'suspended';

export interface SubjectRecord {
  /** `telegram:<id>` | `email:<addr>` | `oidc:<iss|sub>`, or `account:<id>` (Holons ID). */
  subject: string;
  pubkey: string;
  sealed: SealedSecret;
  /**
   * `imported`: carried over from the frozen derivation (same npub).
   * `adopted`: a key the person already held and brought to their account.
   */
  origin: 'random' | 'imported' | 'adopted';
  status: SubjectStatus;
  createdAt: number;
  /** Keys rotated away from, newest first — still sealed, for the re-seat. */
  previous?: { pubkey: string; sealed: SealedSecret; retiredAt: number }[];
}

/** One way into an account: the sign-in a provider vouched for → the account it opens. */
export interface SignInRecord {
  /** `email:<addr>` | `oidc:<iss|sub>` | `telegram:<id>` … (the session `sub` spelling). */
  signIn: string;
  /** `account:<id>`. */
  account: string;
  /** Unix seconds. */
  linkedAt: number;
}

export interface ClientGrant {
  clientPubkey: string;
  subject: string;
  role: string;
  /** sha256 hex of the single-use connect secret. */
  secretHash: string;
  connectedAt: number | null;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  sessionId?: string;
}

export interface AuditInput {
  at: number;
  subject: string;
  client: string;
  method: string;
  kind?: number;
  eventId?: string;
  outcome: 'ok' | 'denied' | 'error';
  reason?: string;
}

export interface AuditEntry extends AuditInput {
  seq: number;
  prev: string;
  hash: string;
}

export interface SignerStore {
  getSubject(subject: string): Promise<SubjectRecord | null>;
  getSubjectByPubkey(pubkey: string): Promise<SubjectRecord | null>;
  putSubject(rec: SubjectRecord): Promise<void>;
  listSubjects(): Promise<SubjectRecord[]>;
  getClient(clientPubkey: string): Promise<ClientGrant | null>;
  putClient(grant: ClientGrant): Promise<void>;
  listClients(subject: string): Promise<ClientGrant[]>;
  getSignIn(signIn: string): Promise<SignInRecord | null>;
  putSignIn(rec: SignInRecord): Promise<void>;
  deleteSignIn(signIn: string): Promise<void>;
  listSignIns(account: string): Promise<SignInRecord[]>;
  /** Append one audit entry (hash-chained to the previous). */
  appendAudit(entry: AuditInput): Promise<AuditEntry>;
  readAudit(opts?: { subject?: string; limit?: number }): Promise<AuditEntry[]>;
}

const GENESIS = '0'.repeat(64);

/** The chain hash of an entry: sha256(prev | canonical JSON of the rest). */
export function auditHash(prev: string, e: AuditInput & { seq: number }): string {
  const body = JSON.stringify([e.seq, e.at, e.subject, e.client, e.method, e.kind ?? null, e.eventId ?? null, e.outcome, e.reason ?? null]);
  return createHash('sha256').update(prev).update('|').update(body).digest('hex');
}

/** Verify an audit chain; returns the index of the first broken entry, or -1. */
export function verifyAuditChain(entries: readonly AuditEntry[]): number {
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.prev !== prev || auditHash(prev, e) !== e.hash || e.seq !== i + 1) return i;
    prev = e.hash;
  }
  return -1;
}

interface State {
  subjects: Record<string, SubjectRecord>;
  clients: Record<string, ClientGrant>;
  signins: Record<string, SignInRecord>;
}

function core(state: State, onChange: () => void, audit: { entries: AuditEntry[]; onAppend: (e: AuditEntry) => void }): SignerStore {
  const clone = <T>(x: T): T => (x == null ? x : (JSON.parse(JSON.stringify(x)) as T));
  return {
    async getSubject(subject) {
      return clone(state.subjects[subject] ?? null);
    },
    async getSubjectByPubkey(pubkey) {
      for (const r of Object.values(state.subjects)) if (r.pubkey === pubkey) return clone(r);
      return null;
    },
    async putSubject(rec) {
      state.subjects[rec.subject] = clone(rec);
      onChange();
    },
    async listSubjects() {
      return Object.values(state.subjects).map(clone);
    },
    async getClient(clientPubkey) {
      return clone(state.clients[clientPubkey] ?? null);
    },
    async putClient(grant) {
      state.clients[grant.clientPubkey] = clone(grant);
      onChange();
    },
    async listClients(subject) {
      return Object.values(state.clients).filter((c) => c.subject === subject).map(clone);
    },
    async getSignIn(signIn) {
      return clone(Object.hasOwn(state.signins, signIn) ? state.signins[signIn] : null);
    },
    async putSignIn(rec) {
      state.signins[rec.signIn] = clone(rec);
      onChange();
    },
    async deleteSignIn(signIn) {
      if (!Object.hasOwn(state.signins, signIn)) return;
      delete state.signins[signIn];
      onChange();
    },
    async listSignIns(account) {
      return Object.values(state.signins)
        .filter((s) => s.account === account)
        .sort((a, b) => a.linkedAt - b.linkedAt || (a.signIn < b.signIn ? -1 : 1))
        .map(clone);
    },
    async appendAudit(input) {
      const last = audit.entries[audit.entries.length - 1];
      const prev = last ? last.hash : GENESIS;
      const withSeq = { ...input, seq: (last?.seq ?? 0) + 1 };
      const entry: AuditEntry = { ...withSeq, prev, hash: auditHash(prev, withSeq) };
      audit.entries.push(entry);
      audit.onAppend(entry);
      return clone(entry);
    },
    async readAudit(opts = {}) {
      let out = audit.entries;
      if (opts.subject) out = out.filter((e) => e.subject === opts.subject);
      if (opts.limit) out = out.slice(-opts.limit);
      return out.map(clone);
    },
  };
}

/** In-memory store (tests, embedded dev). Lost on exit. */
export function createMemoryStore(): SignerStore {
  return core({ subjects: {}, clients: {}, signins: {} }, () => {}, { entries: [], onAppend: () => {} });
}

/**
 * Single-node JSON-file store: `<dir>/signer-state.json` (rewritten
 * atomically, mode 0600) and `<dir>/signer-audit.jsonl` (append-only). The
 * state file holds only ciphertext of keys — the KEK lives in custody.
 */
export function createJsonFileStore(dir: string): SignerStore {
  const statePath = `${dir}/signer-state.json`;
  const auditPath = `${dir}/signer-audit.jsonl`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const state: State = existsSync(statePath)
    ? (JSON.parse(readFileSync(statePath, 'utf8')) as State)
    : { subjects: {}, clients: {}, signins: {} };
  state.subjects ??= {};
  state.clients ??= {};
  state.signins ??= {};
  const entries: AuditEntry[] = existsSync(auditPath)
    ? readFileSync(auditPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as AuditEntry)
    : [];
  if (verifyAuditChain(entries) !== -1) throw new Error(`signer: audit log ${auditPath} fails its hash chain — refusing to start`);
  const persist = () => {
    mkdirSync(dirname(statePath), { recursive: true });
    const tmp = `${statePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, statePath);
  };
  return core(state, persist, {
    entries,
    onAppend: (e) => appendFileSync(auditPath, JSON.stringify(e) + '\n', { mode: 0o600 }),
  });
}
