// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Sign in with a chat app (WhatsApp, Signal). Neither app has a login widget,
// so the proof is a message: the sign-in page shows a one-time code, the
// person sends `login <code>` to the deployment's chat bot from their own
// account, and the bot vouches for which account sent it.
//
//   1. start (web server)  makes a code and a TICKET for the browser that
//                          asked: the ticket names the code's id (never the
//                          code), its app and expiry, signed with the
//                          session secret — only that browser can finish.
//   2. the person sends    `login K7QM-3XRA` to the bot (WhatsApp: a wa.me
//                          link with the text filled in).
//   3. the bot confirms    it writes a CONFIRMATION record to the relays,
//                          keyed by HMAC(code) under the link-code secret
//                          every bot shares, holding the sender SEALED
//                          (AES-256-GCM under a custody key-encryption key).
//   4. status (web server) polls with the ticket: reads the record, opens
//                          the seal, burns the id (single use) and mints the
//                          session for that account — the same key the bot
//                          derives for them in their groups, so they land as
//                          the member their groups already know.
//
// Why sealed: the record sits in a shared, open namespace. The seal keeps
// the account id (a WhatsApp LID / Signal ACI — phone-number-grade data) off
// the relays in the clear, and its tag is the record's AUTHENTICITY: nobody
// without the deployment's custody can forge "code X was sent by account Y".
// The additional data binds the seal to its record id, app and times, so a
// sealed grant cannot be replayed under another code.
//
// A chat account linked to a Telegram person (`/linkcode`, see
// sandbox/linkCode) carries that person in the grant: the session is then
// the person's Telegram identity — one person, whichever app they sign in
// with.
//
// FROZEN while codes live: CHAT_LOGIN_SEAL_CONTEXT, the id and ticket
// domains, the AAD spelling.

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { generateLinkCode, LINK_CODES_NAMESPACE, normalizeLinkCode, type LinkCodeDB } from '../sandbox/linkCode.js';
import { CHAT_SURFACES, type ChatSurface, type KeyCustody } from './custody.js';
import { safeReturnTo } from './magic-link.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Lens (in the shared link-code namespace) of login confirmations. */
export const CHAT_LOGIN_LENS = 'chatLogins';
/** `KeyCustody.wrappingKey` context of the seal key. FROZEN. */
export const CHAT_LOGIN_SEAL_CONTEXT = 'chat-login-seal';
/** How long a code may wait for its message. */
export const CHAT_LOGIN_TTL_S = 10 * 60;
/** How long a confirmation stays redeemable after the message arrived. */
export const CHAT_LOGIN_CONFIRM_TTL_S = 5 * 60;

const ID_DOMAIN = 'holons-chat-login';
const TICKET_DOMAIN = 'holons-chat-login-ticket-v1';
const HEX64 = /^[0-9a-f]{64}$/;
const HEX = /^[0-9a-f]+$/;
/** A native app's challenge: b64url(sha256(verifier)), 43 characters. */
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

/** Whether a value names a chat app people can sign in with. */
export function isChatSurface(v: unknown): v is ChatSurface {
  return typeof v === 'string' && (CHAT_SURFACES as readonly string[]).includes(v);
}

// ── Codes ────────────────────────────────────────────────────────────────

/** A fresh code like `K7QM-3XRA` (the link-code alphabet: no 0/O, 1/I/L). */
export function newChatLoginCode(random?: (n: number) => Uint8Array): string {
  return generateLinkCode(random);
}

/**
 * Record id of a code: HMAC-SHA256(secret, domain:code). Its own domain, so
 * a login code and a link code never name the same record.
 */
export function chatLoginId(code: string, secret: string): string {
  const norm = normalizeLinkCode(code);
  if (!norm) throw new Error('not a login code');
  if (!secret) throw new Error('chatLoginId: a server secret is required');
  return bytesToHex(hmac(sha256, enc.encode(secret), enc.encode(`${ID_DOMAIN}:${norm}`)));
}

/** The message the person sends the bot. */
export function chatLoginText(code: string): string {
  const norm = normalizeLinkCode(code);
  if (!norm) throw new Error('not a login code');
  return `login ${norm}`;
}

/**
 * The code in a private message, when the message is the login command
 * (`login K7QM-3XRA`, `/login k7qm3xra`); null otherwise. A bare `login`
 * yields '' — the command without a usable code.
 */
export function parseChatLoginCommand(text: unknown): string | null {
  const m = /^[/!]?login(?:\s+(.*))?$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  return normalizeLinkCode(m[1] ?? '') ?? '';
}

/** A bot's phone number as digits (E.164 without the +), or null. */
export function normalizeChatNumber(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/[\s().-]/g, '').replace(/^\+/, '');
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

/**
 * Where the person sends the message from: WhatsApp opens the chat with the
 * text filled in; Signal opens the chat (it has no prefilled text).
 */
export function chatLoginUrl(surface: ChatSurface, number: string, code: string): string {
  const n = normalizeChatNumber(number);
  if (!n) throw new Error('chatLoginUrl: not a phone number');
  if (surface === 'whatsapp') return `https://wa.me/${n}?text=${encodeURIComponent(chatLoginText(code))}`;
  return `https://signal.me/#p/+${n}`;
}

// ── Ticket: what the browser that asked holds ─────────────────────────────

export interface ChatLoginTicket {
  v: 1;
  /** `chatLoginId(code)` — never the code. */
  id: string;
  provider: ChatSurface;
  /** Unix seconds. */
  exp: number;
  /** Same-origin path to land on after sign-in. */
  rt?: string;
  /** The native app's challenge, when the app asked (see magic-link). */
  chal?: string;
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
}

function ticketMac(secret: string, body: string): Uint8Array {
  const k = hmac(sha256, enc.encode(secret), enc.encode(TICKET_DOMAIN));
  return hmac(sha256, k, enc.encode(`${TICKET_DOMAIN}.${body}`));
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/**
 * Start a chat sign-in: a new code, and the ticket for the browser that
 * asked. `idSecret` is the link-code secret the bots share (`chatLinkSecret`);
 * `ticketSecret` the server's session secret.
 */
export function startChatLogin(opts: {
  provider: ChatSurface;
  idSecret: string;
  ticketSecret: string;
  returnTo?: unknown;
  nativeChallenge?: string;
  now?: number;
  ttlS?: number;
  random?: (n: number) => Uint8Array;
}): { code: string; ticket: string; expiresAt: number } {
  if (!isChatSurface(opts.provider)) throw new Error('startChatLogin: unknown chat app');
  if (!opts.ticketSecret) throw new Error('startChatLogin: a ticket secret is required');
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const code = newChatLoginCode(opts.random);
  const payload: ChatLoginTicket = {
    v: 1,
    id: chatLoginId(code, opts.idSecret),
    provider: opts.provider,
    exp: now + (opts.ttlS ?? CHAT_LOGIN_TTL_S),
  };
  const rt = safeReturnTo(opts.returnTo);
  if (rt) payload.rt = rt;
  if (opts.nativeChallenge !== undefined) {
    if (!CHALLENGE_RE.test(opts.nativeChallenge)) throw new Error('startChatLogin: malformed native challenge');
    payload.chal = opts.nativeChallenge;
  }
  const body = b64url(enc.encode(JSON.stringify(payload)));
  return { code, ticket: `${body}.${b64url(ticketMac(opts.ticketSecret, body))}`, expiresAt: payload.exp };
}

export type ChatLoginTicketVerdict =
  | { ok: true; ticket: ChatLoginTicket }
  | { ok: false; reason: 'malformed' | 'bad-signature' | 'expired' };

/** Check a ticket's signature and expiry. */
export function verifyChatLoginTicket(
  ticket: unknown,
  opts: { secret: string; now?: number },
): ChatLoginTicketVerdict {
  if (typeof ticket !== 'string' || ticket.length > 2048) return { ok: false, reason: 'malformed' };
  const parts = ticket.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  let mac: Uint8Array;
  try {
    mac = fromB64url(parts[1]);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!opts.secret || !equalBytes(mac, ticketMac(opts.secret, parts[0]))) return { ok: false, reason: 'bad-signature' };
  let t: ChatLoginTicket;
  try {
    t = JSON.parse(dec.decode(fromB64url(parts[0])));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (t?.v !== 1 || !HEX64.test(String(t.id)) || !isChatSurface(t.provider) || typeof t.exp !== 'number') {
    return { ok: false, reason: 'malformed' };
  }
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (now >= t.exp) return { ok: false, reason: 'expired' };
  return { ok: true, ticket: t };
}

// ── Confirmation: what the bot writes ─────────────────────────────────────

/** Who sent the code, as the bot vouches for it. */
export interface ChatLoginGrant {
  provider: ChatSurface;
  /** The account id the bot derives the member key from (WhatsApp LID, Signal ACI). */
  subject: string;
  /** The Telegram person this account is linked to, if any. */
  person?: string;
}

export interface ChatLoginRecord {
  /** `chatLoginId(code)`. */
  id: string;
  provider: ChatSurface;
  /** hex(iv ‖ AES-256-GCM(grant)). */
  sealed: string;
  /** Unix seconds. */
  confirmedAt: number;
  expiresAt: number;
}

export function isChatLoginRecord(v: unknown): v is ChatLoginRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<ChatLoginRecord>;
  return (
    typeof r.id === 'string' &&
    HEX64.test(r.id) &&
    isChatSurface(r.provider) &&
    typeof r.sealed === 'string' &&
    r.sealed.length > 24 &&
    r.sealed.length % 2 === 0 &&
    HEX.test(r.sealed) &&
    typeof r.confirmedAt === 'number' &&
    typeof r.expiresAt === 'number'
  );
}

/** The 32-byte seal key, from the deployment's custody (bots and web alike). */
export async function chatLoginSealKey(custody: Pick<KeyCustody, 'wrappingKey'>): Promise<Uint8Array> {
  return custody.wrappingKey(CHAT_LOGIN_SEAL_CONTEXT);
}

function aad(r: Pick<ChatLoginRecord, 'id' | 'provider' | 'confirmedAt' | 'expiresAt'>) {
  return new Uint8Array(enc.encode(`${ID_DOMAIN}|${r.id}|${r.provider}|${r.confirmedAt}|${r.expiresAt}`));
}

async function aesKey(raw: Uint8Array, usage: 'encrypt' | 'decrypt') {
  if (!(raw instanceof Uint8Array) || raw.length !== 32) throw new Error('chat login: the seal key must be 32 bytes');
  return globalThis.crypto.subtle.importKey('raw', new Uint8Array(raw), 'AES-GCM', false, [usage]);
}

/**
 * The record a bot writes when `login <code>` arrives from an account. Null
 * when the text is not a usable code.
 */
export async function confirmChatLogin(opts: {
  code: string;
  idSecret: string;
  sealKey: Uint8Array;
  grant: ChatLoginGrant;
  now?: number;
  ttlS?: number;
}): Promise<ChatLoginRecord | null> {
  const norm = normalizeLinkCode(opts.code);
  if (!norm) return null;
  const { provider } = opts.grant;
  const subject = String(opts.grant.subject ?? '').trim();
  if (!isChatSurface(provider) || !subject) throw new Error('confirmChatLogin: a chat account is required');
  const confirmedAt = opts.now ?? Math.floor(Date.now() / 1000);
  const head = {
    id: chatLoginId(norm, opts.idSecret),
    provider,
    confirmedAt,
    expiresAt: confirmedAt + (opts.ttlS ?? CHAT_LOGIN_CONFIRM_TTL_S),
  };
  const grant: ChatLoginGrant = { provider, subject };
  if (opts.grant.person) grant.person = String(opts.grant.person);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(head) },
      await aesKey(opts.sealKey, 'encrypt'),
      new Uint8Array(enc.encode(JSON.stringify(grant))),
    ),
  );
  const sealed = new Uint8Array(iv.length + ct.length);
  sealed.set(iv);
  sealed.set(ct, iv.length);
  return { ...head, sealed: bytesToHex(sealed) };
}

export type ChatLoginOpenVerdict =
  | { ok: true; grant: ChatLoginGrant }
  | { ok: false; reason: 'pending' | 'expired' | 'invalid' };

/**
 * Open the confirmation for a ticket's id. `pending` = no message yet;
 * `invalid` = anything that is not a record this deployment sealed for this
 * id and app (forged, tampered, replayed under another code).
 */
export async function openChatLogin(
  raw: unknown,
  opts: { id: string; provider: ChatSurface; sealKey: Uint8Array; now?: number },
): Promise<ChatLoginOpenVerdict> {
  if (raw == null) return { ok: false, reason: 'pending' };
  if (!isChatLoginRecord(raw) || raw.id !== opts.id || raw.provider !== opts.provider) {
    return { ok: false, reason: 'invalid' };
  }
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (now >= raw.expiresAt) return { ok: false, reason: 'expired' };
  let grant: ChatLoginGrant;
  try {
    const bytes = new Uint8Array(hexToBytes(raw.sealed));
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: aad(raw) },
      await aesKey(opts.sealKey, 'decrypt'),
      bytes.slice(12),
    );
    grant = JSON.parse(dec.decode(plain));
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (grant?.provider !== raw.provider || typeof grant.subject !== 'string' || !grant.subject) {
    return { ok: false, reason: 'invalid' };
  }
  const out: ChatLoginGrant = { provider: grant.provider, subject: grant.subject };
  if (typeof grant.person === 'string' && /^-?\d+$/.test(grant.person)) out.person = grant.person;
  return { ok: true, grant: out };
}

/**
 * Open the confirmation among several records found under a ticket's id
 * (a relay holds one per author, and anyone may write one): the first this
 * deployment sealed. A record that is not ours is nobody's confirmation, so
 * beside none of ours the answer is still `pending`, never `invalid`.
 */
export async function openChatLoginAmong(
  raws: readonly unknown[],
  opts: { id: string; provider: ChatSurface; sealKey: Uint8Array; now?: number },
): Promise<ChatLoginOpenVerdict> {
  let expired = false;
  for (const raw of raws) {
    if (raw == null) continue;
    const v = await openChatLogin(raw, opts);
    if (v.ok) return v;
    // Only a record we can tell is ours may say the confirmation ran out.
    if (v.reason === 'expired' && (await openChatLogin(raw, { ...opts, now: 0 })).ok) expired = true;
  }
  return { ok: false, reason: expired ? 'expired' : 'pending' };
}

// ── Storage ──────────────────────────────────────────────────────────────

/** Write a confirmation where every server of the deployment reads it. */
export async function storeChatLogin(db: Pick<LinkCodeDB, 'put'>, record: ChatLoginRecord): Promise<void> {
  if (!isChatLoginRecord(record)) throw new Error('invalid chat login record');
  await db.put(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, record);
}

/**
 * Every record stored under an id, newest first (raw, for
 * `openChatLoginAmong`), from a reader that can list them; else the one
 * `readChatLogin` gives.
 */
export async function readChatLogins(
  db: Pick<LinkCodeDB, 'get'> & { all?: (holon: string, lens: string, key: string) => Promise<unknown[]> },
  id: string,
): Promise<unknown[]> {
  if (!HEX64.test(String(id))) return [];
  if (typeof db.all !== 'function') {
    const one = await readChatLogin(db, id);
    return one == null ? [] : [one];
  }
  try {
    return (await db.all(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, id)) ?? [];
  } catch {
    return [];
  }
}

/** The stored confirmation for an id (raw, for `openChatLogin`), or null. */
export async function readChatLogin(db: Pick<LinkCodeDB, 'get'>, id: string): Promise<unknown> {
  if (!HEX64.test(String(id))) return null;
  try {
    return (await db.get(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, id)) ?? null;
  } catch {
    return null;
  }
}
