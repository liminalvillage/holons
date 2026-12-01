// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Cross-app linking: one community with a group on WhatsApp and one on
// Signal shares one holon. A one-time link code is issued in the group that
// is already bound (group A) by someone allowed to link its holon, and
// redeemed in the other group (group B) by one of B's admins. Possession of
// the code is the proof that crosses apps: a person's WhatsApp and Signal
// keys are unrelated, so B's admin is not (yet) a holon admin by key.
//
// The code itself is never stored: the record is keyed by an HMAC of the
// code under the server secret both bots share (NOSTR_DERIVATION_SECRET), so
// reading the relays does not reveal a usable code, and a short code cannot
// be brute-forced offline. Records expire quickly and are used once.

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { chatBindingId, isBindableHolonId, type ChatBinding } from './binding.js';

/** Namespace (holon slot) shared by every chat transport for link codes. */
export const LINK_CODES_NAMESPACE = '__chatlinks__';
/** Lens holding link code records. */
export const LINK_CODES_LENS = 'linkCodes';

/** Default lifetime of a link code. */
export const LINK_CODE_TTL_MS = 15 * 60 * 1000;

/** Unambiguous alphabet (no 0/O, 1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/;

/** A fresh code like `K7QM-3XRA` (40 bits from a CSPRNG). */
export function generateLinkCode(random: (n: number) => Uint8Array = defaultRandom): string {
  const bytes = random(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += '-';
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

function defaultRandom(n: number): Uint8Array {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

/** The canonical form of a typed code, or null when it cannot be one. */
export function normalizeLinkCode(raw: unknown): string | null {
  const s = String(raw ?? '')
    .toUpperCase()
    .replace(/[\s_-]+/g, '');
  if (s.length !== 8) return null;
  const code = `${s.slice(0, 4)}-${s.slice(4)}`;
  return CODE_RE.test(code) ? code : null;
}

/** Whether some text looks like a link code (vs. a holon id). */
export function looksLikeLinkCode(raw: unknown): boolean {
  return normalizeLinkCode(raw) !== null && /^[A-Za-z2-9]{4}[-\s]?[A-Za-z2-9]{4}$/.test(String(raw ?? '').trim());
}

/** Record id for a code: HMAC-SHA256(secret, code), hex. */
export function linkCodeId(code: string, secret: string): string {
  const norm = normalizeLinkCode(code);
  if (!norm) throw new Error('not a link code');
  if (!secret) throw new Error('linkCodeId: a server secret is required');
  const enc = new TextEncoder();
  return bytesToHex(hmac(sha256, enc.encode(secret), enc.encode(`holons-chat-link:${norm}`)));
}

export interface LinkCodeRecord {
  /** `linkCodeId(code, secret)` — never the code. */
  id: string;
  holonId: string;
  /** Binding the code was issued from. */
  sourceBindingId: string;
  sourceProvider: string;
  /** Member key of who issued it. */
  issuedBy: string;
  issuedAt: number;
  expiresAt: number;
  /** Set once redeemed. */
  usedAt?: number;
  /** Binding id it was redeemed into. */
  usedBy?: string;
}

export function isLinkCodeRecord(v: unknown): v is LinkCodeRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<LinkCodeRecord>;
  return (
    typeof r.id === 'string' &&
    /^[0-9a-f]{64}$/.test(r.id) &&
    isBindableHolonId(r.holonId) &&
    typeof r.sourceBindingId === 'string' &&
    typeof r.sourceProvider === 'string' &&
    typeof r.issuedBy === 'string' &&
    typeof r.issuedAt === 'number' &&
    typeof r.expiresAt === 'number'
  );
}

export type IssueRefusal = 'not-bound' | 'not-chat-admin' | 'not-holon-admin';

/**
 * Whether someone in group A may issue a code for A's holon: the same rule
 * as linking it (`canLinkHolon`): a group admin who is an admin of the
 * holon, or an operator.
 */
export function canIssueLinkCode(input: {
  binding: ChatBinding | null;
  actorIsChatAdmin: boolean;
  actorHolonRole: 'admin' | 'member' | null;
  actorIsOperator: boolean;
}): { ok: true } | { ok: false; refused: IssueRefusal } {
  if (!input.binding) return { ok: false, refused: 'not-bound' };
  if (input.actorIsOperator) return { ok: true };
  if (!input.actorIsChatAdmin) return { ok: false, refused: 'not-chat-admin' };
  if (input.actorHolonRole !== 'admin') return { ok: false, refused: 'not-holon-admin' };
  return { ok: true };
}

/** A new code and the record to store for it. */
export function issueLinkCode(input: {
  binding: ChatBinding;
  issuedBy: string;
  secret: string;
  now?: number;
  ttlMs?: number;
  random?: (n: number) => Uint8Array;
}): { code: string; record: LinkCodeRecord } {
  const now = input.now ?? Date.now();
  const code = generateLinkCode(input.random);
  return {
    code,
    record: {
      id: linkCodeId(code, input.secret),
      holonId: input.binding.holonId,
      sourceBindingId: input.binding.id,
      sourceProvider: input.binding.provider,
      issuedBy: input.issuedBy,
      issuedAt: now,
      expiresAt: now + Math.max(60_000, input.ttlMs ?? LINK_CODE_TTL_MS),
    },
  };
}

export type RedeemRefusal =
  | 'unknown-code'
  | 'expired'
  | 'used'
  | 'same-chat'
  | 'not-chat-admin'
  | 'already-bound'
  | 'bound-elsewhere';

/**
 * Whether a code may bind group B (`provider`/`chatId`) to the code's
 * holon. Takes a group admin of B (or an operator). A group already bound to
 * another holon is not silently moved: only an operator may rebind it.
 */
export function redeemLinkCode(input: {
  record: LinkCodeRecord | null;
  provider: string;
  chatId: string;
  current: ChatBinding | null;
  actorIsChatAdmin: boolean;
  actorIsOperator: boolean;
  now?: number;
}): { ok: true; holonId: string } | { ok: false; refused: RedeemRefusal } {
  const now = input.now ?? Date.now();
  const r = input.record;
  if (!r || !isLinkCodeRecord(r)) return { ok: false, refused: 'unknown-code' };
  if (r.usedAt) return { ok: false, refused: 'used' };
  if (now >= r.expiresAt) return { ok: false, refused: 'expired' };
  if (r.sourceBindingId === chatBindingId(input.provider, input.chatId)) return { ok: false, refused: 'same-chat' };
  if (!input.actorIsChatAdmin && !input.actorIsOperator) return { ok: false, refused: 'not-chat-admin' };
  if (input.current?.holonId === r.holonId) return { ok: false, refused: 'already-bound' };
  if (input.current && !input.actorIsOperator) return { ok: false, refused: 'bound-elsewhere' };
  return { ok: true, holonId: r.holonId };
}

/** The record after a successful redemption. */
export function markLinkCodeUsed(record: LinkCodeRecord, usedBy: string, now = Date.now()): LinkCodeRecord {
  return { ...record, usedAt: now, usedBy };
}
