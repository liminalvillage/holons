// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// One link code, two scopes. Making two groups the same holon and making two
// accounts the same person is the same act — a person IS a holon (their
// personal holon) — so one one-time code does both, on every bot, with one
// command (`/linkcode`). WHERE the code is issued decides what it links:
//
//   • scope 'group' — issued in a group chat, for the holon that group is
//     bound to (a Telegram group's holon is its chat id). Redeemed in a group
//     on another app by one of that group's admins: their group is bound to
//     the same holon. Possession of
//     the code is the proof that crosses apps: a person's WhatsApp, Signal
//     and Telegram keys are unrelated, so B's admin is not (yet) a holon
//     admin by key.
//
//   • scope 'person' — issued in a private chat with the bot (or `/linkcode
//     me` in a group, always DELIVERED privately), for the issuer as a
//     person: their personal holon and their account key. Redeemed in a
//     private chat with another app's bot by a DIFFERENT account: the two
//     accounts become one person. The person's canonical home is their
//     Telegram personal holon (holon id = the Telegram id; the kind-31926
//     attestation for `telegram:<id>` is Telegram's), so one side must be
//     Telegram: the other account's derived key is seated in that holon.
//     Two non-Telegram accounts have no person holon to merge into yet and
//     are refused.
//
// Both scopes redeem through ONE function, `redeemHolonLink`: bind the
// presence (a group, or an account) to the code's holon and seat its key(s)
// in the holon's signed members log (see "Redemption" below).
//
// Skipping the Nostr proof note (`verifyKeyLinkProof`) is sound on the
// person path only: the service derived BOTH keys, so a code that went
// privately to one account and came back from the other proves the same
// human controls both — the very thing the proof note proves for a
// self-held key.
//
// The code itself is never stored: the record is keyed by an HMAC of the
// code under the server secret every bot of the deployment shares
// (`@holons/core/auth` chatLinkSecret), so reading the relays does not
// reveal a usable code, and a short code cannot be brute-forced offline.
// Records expire quickly and are used once. Privacy: a record holds opaque
// holon ids and pubkeys, never a phone number or a WhatsApp LID. A key
// already bound to another person is never moved silently: the person
// bindings (`PERSON_BINDINGS_LENS`) remember whose it is, and a binding
// counts only while that person still lists the key (`/key unlink` frees it).

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { linkedKeysOf, linkUserKey, normalizePubkey, type LinkKeyOptions } from '../users/keys.js';
import type { TelegramUserLike, UserDB, UserProfile } from '../users/types.js';
import { chatBindingId, isBindableHolonId, isChatBinding, makeChatBinding, type ChatBinding } from './binding.js';

/** Namespace (holon slot) every bot shares for link codes. */
export const LINK_CODES_NAMESPACE = '__chatlinks__';
/** Lens holding link code records (both scopes). */
export const LINK_CODES_LENS = 'linkCodes';
/**
 * Lens (in `LINK_CODES_NAMESPACE`) of person bindings: an account
 * (`<provider>:<its key>`) bound to a Telegram personal holon. Shared by
 * every bot, so a key bound to one person is never silently moved to another.
 */
export const PERSON_BINDINGS_LENS = 'personBindings';

/** Default lifetime of a link code. */
export const LINK_CODE_TTL_MS = 15 * 60 * 1000;

/** The provider id of the Telegram bot: the home of a person. */
export const TELEGRAM_PROVIDER = 'telegram';

/** Unambiguous alphabet (no 0/O, 1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/;
const HEX64 = /^[0-9a-f]{64}$/;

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

/** Record id for a code: HMAC-SHA256(secret, code), hex. One domain for both scopes. */
export function linkCodeId(code: string, secret: string): string {
  const norm = normalizeLinkCode(code);
  if (!norm) throw new Error('not a link code');
  if (!secret) throw new Error('linkCodeId: a server secret is required');
  const enc = new TextEncoder();
  return bytesToHex(hmac(sha256, enc.encode(secret), enc.encode(`holons-chat-link:${norm}`)));
}

/** What a code links: a group into a holon, or an account into a person. */
export type LinkCodeScope = 'group' | 'person';

export interface LinkCodeRecord {
  /** `linkCodeId(code, secret)` — never the code. */
  id: string;
  scope: LinkCodeScope;
  /**
   * The holon it links into. group: the holon the issuing group is bound to.
   * person: the issuer's personal holon — the Telegram id on Telegram; on an
   * app without personal holons, the account key itself.
   */
  holonId: string;
  /** App it was issued on (`whatsapp`, `signal`, `telegram`). */
  sourceProvider: string;
  /** group: the binding id of the issuing group (`<provider>:<chatId>`). */
  sourceBindingId?: string;
  /**
   * The issuer's account key (their derived pubkey on that app). person: the
   * key that merges — 64-hex. Never a phone number or LID.
   */
  issuedBy: string;
  issuedAt: number;
  expiresAt: number;
  /** Set once redeemed. */
  usedAt?: number;
  /** group: the binding id it was redeemed into; person: the redeeming account key. */
  usedBy?: string;
}

export function isLinkCodeRecord(v: unknown): v is LinkCodeRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<LinkCodeRecord>;
  const common =
    typeof r.id === 'string' &&
    HEX64.test(r.id) &&
    isBindableHolonId(r.holonId) &&
    typeof r.sourceProvider === 'string' &&
    !!r.sourceProvider &&
    typeof r.issuedBy === 'string' &&
    typeof r.issuedAt === 'number' &&
    typeof r.expiresAt === 'number';
  if (!common) return false;
  if (r.scope === 'group') return typeof r.sourceBindingId === 'string' && !!r.sourceBindingId;
  if (r.scope === 'person') return HEX64.test(r.issuedBy!);
  return false;
}

export type IssueRefusal = 'not-bound' | 'not-chat-admin' | 'not-holon-admin';

/**
 * Whether someone in group A may issue a group code for A's holon: the same
 * rule as linking it (`canLinkHolon`): a group admin who is an admin of the
 * holon, or an operator. (On Telegram a group admin IS the holon's admin.)
 */
export function canIssueLinkCode(input: {
  binding: Pick<ChatBinding, 'holonId'> | null;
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

/** Who issues a code: a group (its binding) or a person (their account). */
export type LinkCodeSource =
  | {
      scope: 'group';
      /** The issuing group: its app, chat id and the holon it is bound to. */
      binding: Pick<ChatBinding, 'provider' | 'chatId' | 'holonId'>;
      /** Account key of the admin issuing it. */
      issuedBy: string;
    }
  | {
      scope: 'person';
      /** The app the account is on. */
      provider: string;
      /** The account's derived pubkey (hex or npub). */
      key: string;
      /** Their personal holon, when the app has one (the Telegram id). Default: the key. */
      personalHolon?: string;
    };

/**
 * A new code and the record to store for it. Throws on a person source
 * without a parsable key, or a source that names no holon.
 */
export function issueLinkCode(
  input: LinkCodeSource & {
    secret: string;
    now?: number;
    ttlMs?: number;
    random?: (n: number) => Uint8Array;
  },
): { code: string; record: LinkCodeRecord } {
  const now = input.now ?? Date.now();
  const code = generateLinkCode(input.random);
  const times = { issuedAt: now, expiresAt: now + Math.max(60_000, input.ttlMs ?? LINK_CODE_TTL_MS) };
  const id = linkCodeId(code, input.secret);
  let record: LinkCodeRecord;
  if (input.scope === 'group') {
    const b = input.binding;
    record = {
      id,
      scope: 'group',
      holonId: b.holonId,
      sourceProvider: slug(b.provider),
      sourceBindingId: chatBindingId(b.provider, b.chatId),
      issuedBy: input.issuedBy,
      ...times,
    };
  } else {
    const key = normalizePubkey(input.key);
    if (!key) throw new Error('issueLinkCode: a person code needs a 64-char hex pubkey or an npub');
    const provider = slug(input.provider);
    if (!provider) throw new Error('issueLinkCode: a provider is required');
    record = {
      id,
      scope: 'person',
      holonId: input.personalHolon ? String(input.personalHolon) : key,
      sourceProvider: provider,
      issuedBy: key,
      ...times,
    };
  }
  if (!isLinkCodeRecord(record)) throw new Error('issueLinkCode: the source names no holon');
  return { code, record };
}

function slug(s: unknown): string {
  return String(s ?? '').trim().toLowerCase();
}

/** The record after a successful redemption (`usedBy` = the binding it made). */
export function markLinkCodeUsed(record: LinkCodeRecord, usedBy: string, now = Date.now()): LinkCodeRecord {
  return { ...record, usedAt: now, usedBy };
}

// ── Redemption: one act for both scopes ──────────────────────────────────
//
// Redeeming any code binds a chat presence to the code's holon and seats the
// presence's key(s) in that holon's signed `_members` log:
//
//   group code, redeemed in a group   → the group is bound to the holon, its
//                                       participants seated (the roster sync);
//   person code, redeemed privately   → the account (provider + its derived
//                                       key, never its phone/LID) is bound to
//                                       the person's Telegram personal holon,
//                                       and its key seated there as a member.
//
// "Same person" is derived from that seat. `linkedKeys` on the personal
// `users` record stays the projection the 31926 attestation, the linked-keys
// resolver and the Telegram bot's roster sync read — written here in the
// same act, so the bot's next roster sync keeps the seat instead of pruning
// it, and `/key unlink` (which drops the projection) lets that sync unseat it.

/** Where a code is redeemed: a group chat, or an account in a private chat. */
export type LinkPresence =
  | {
      scope: 'group';
      provider: string;
      chatId: string;
      chatName?: string;
      /** The redeeming admin's account key. */
      actorKey: string;
      actorIsChatAdmin: boolean;
      actorIsOperator: boolean;
      /** The group's current binding, if any. */
      current: Pick<ChatBinding, 'holonId'> | null;
    }
  | {
      scope: 'person';
      account: LinkAccount;
      /** The redeemer's Telegram user (names a profile created on first link). */
      telegramUser?: TelegramUserLike;
    };

/** One account, as a person link sees it. */
export interface LinkAccount {
  /** The app (`telegram`, `whatsapp`, `signal`). */
  provider: string;
  /** The account's derived pubkey. */
  key: string;
  /** Their personal holon (the Telegram id on Telegram). */
  personalHolon?: string;
}

export type RedeemRefusal =
  | 'unknown-code'
  | 'expired'
  | 'used'
  | 'wrong-scope'
  // group
  | 'same-chat'
  | 'not-chat-admin'
  | 'already-bound'
  | 'bound-elsewhere'
  // person
  | 'same-account'
  | 'both-telegram'
  | 'no-telegram-side'
  | 'linked-elsewhere'
  | 'cannot-seat';

/** What a code may do where it is redeemed: the holon, and the binding + keys to seat. */
interface LinkPlan {
  holonId: string;
  binding: ChatBinding;
  keys: string[];
  /** person: the account joining the Telegram person, and its app. */
  person?: { telegramId: string; key: string; surface: string };
}

/** Shared checks: known, unused, fresh, of the scope the place takes. */
function checkRecord(
  r: LinkCodeRecord | null | undefined,
  scope: LinkCodeScope,
  now: number,
): { ok: true; record: LinkCodeRecord } | { ok: false; refused: 'unknown-code' | 'used' | 'expired' | 'wrong-scope' } {
  if (!r || !isLinkCodeRecord(r)) return { ok: false, refused: 'unknown-code' };
  if (r.usedAt) return { ok: false, refused: 'used' };
  if (now >= r.expiresAt) return { ok: false, refused: 'expired' };
  if (r.scope !== scope) return { ok: false, refused: 'wrong-scope' };
  return { ok: true, record: r };
}

/**
 * The pure rule (both scopes): may this code link here, and into what?
 *
 * Group: a group admin of the other group (or an operator); not the issuing
 * group; a group bound to another holon is only moved by an operator.
 * Person: a different account, one side Telegram (the person's home) —
 * whichever side that is, the other account's key joins it.
 */
export function planHolonLink(input: {
  record: LinkCodeRecord | null;
  presence: LinkPresence;
  now?: number;
}): ({ ok: true } & LinkPlan) | { ok: false; refused: RedeemRefusal } {
  const now = input.now ?? Date.now();
  const p = input.presence;
  const check = checkRecord(input.record, p.scope, now);
  if (!check.ok) return check;
  const r = check.record;

  if (p.scope === 'group') {
    if (r.sourceBindingId === chatBindingId(p.provider, p.chatId)) return { ok: false, refused: 'same-chat' };
    if (!p.actorIsChatAdmin && !p.actorIsOperator) return { ok: false, refused: 'not-chat-admin' };
    if (p.current?.holonId === r.holonId) return { ok: false, refused: 'already-bound' };
    if (p.current && !p.actorIsOperator) return { ok: false, refused: 'bound-elsewhere' };
    const binding = makeChatBinding({
      provider: p.provider,
      chatId: p.chatId,
      holonId: r.holonId,
      mode: 'linked',
      ...(p.chatName ? { chatName: p.chatName } : {}),
      boundBy: p.actorKey,
      now,
    });
    return { ok: true, holonId: r.holonId, binding, keys: [] };
  }

  const issuer: LinkAccount = { provider: r.sourceProvider, key: r.issuedBy, personalHolon: r.holonId };
  const redeemer: LinkAccount = { ...p.account, provider: slug(p.account.provider) };
  const redeemerKey = normalizePubkey(redeemer.key);
  const tgIssuer = issuer.provider === TELEGRAM_PROVIDER;
  const tgRedeemer = redeemer.provider === TELEGRAM_PROVIDER;
  const sameTelegram = tgIssuer && tgRedeemer && String(redeemer.personalHolon ?? '') === issuer.personalHolon;
  if (!redeemerKey || redeemerKey === issuer.key || sameTelegram) return { ok: false, refused: 'same-account' };
  if (tgIssuer && tgRedeemer) return { ok: false, refused: 'both-telegram' };
  if (!tgIssuer && !tgRedeemer) return { ok: false, refused: 'no-telegram-side' };
  const telegramId = String((tgIssuer ? issuer : redeemer).personalHolon ?? '').trim();
  if (!isBindableHolonId(telegramId)) return { ok: false, refused: 'unknown-code' };
  const other = tgIssuer ? { provider: redeemer.provider, key: redeemerKey } : issuer;
  // The account's binding: its app + its KEY (never a phone number or LID).
  const binding = makeChatBinding({
    provider: other.provider,
    chatId: other.key,
    holonId: telegramId,
    mode: 'linked',
    boundBy: redeemerKey,
    now,
  });
  return {
    ok: true,
    holonId: telegramId,
    binding,
    keys: [other.key],
    person: { telegramId, key: other.key, surface: other.provider },
  };
}

// ── Storage ──────────────────────────────────────────────────────────────

/** Where link code records live: any Holosphere-shaped store every bot shares. */
export type LinkCodeDB = Pick<UserDB, 'get' | 'put'>;

async function readRecord(db: LinkCodeDB, lens: string, id: string): Promise<unknown> {
  try {
    return await db.get(LINK_CODES_NAMESPACE, lens, id);
  } catch {
    return null;
  }
}

/** Store a freshly issued (or used) record. */
export async function storeLinkCode(db: LinkCodeDB, record: LinkCodeRecord): Promise<void> {
  if (!isLinkCodeRecord(record)) throw new Error('invalid link code record');
  await db.put(LINK_CODES_NAMESPACE, LINK_CODES_LENS, record);
}

/** The stored record for a typed code, or null (unparsable, unknown, unreadable). */
export async function findLinkCode(db: LinkCodeDB, code: string, secret: string): Promise<LinkCodeRecord | null> {
  const norm = normalizeLinkCode(code);
  if (!norm || !secret) return null;
  const id = linkCodeId(norm, secret);
  const raw = await readRecord(db, LINK_CODES_LENS, id);
  return isLinkCodeRecord(raw) && raw.id === id ? raw : null;
}

/**
 * The Telegram person an account key is bound to, or null. The binding
 * counts only while that person still lists the key (`/key unlink` frees
 * it). Reads without creating anything.
 */
export async function personOfAccount(db: LinkCodeDB, provider: string, key: string): Promise<string | null> {
  const pk = normalizePubkey(key);
  if (!pk) return null;
  const raw = await readRecord(db, PERSON_BINDINGS_LENS, chatBindingId(provider, pk));
  const owner = isChatBinding(raw) ? raw.holonId : null;
  if (!owner) return null;
  let profile: unknown = null;
  try {
    profile = await db.get(owner, 'users', owner);
  } catch {
    // Unknown → treat the binding as standing: never move a key on a failed read.
    return owner;
  }
  return linkedKeysOf(profile as UserProfile | null).includes(pk) ? owner : null;
}

export type HolonLinkResult =
  | {
      ok: true;
      scope: LinkCodeScope;
      holonId: string;
      /** The app the code was issued on. */
      source: string;
      binding: ChatBinding;
      /** Keys seated in the holon's members log by this act (as the seat port reports). */
      seated: string[];
      /** person: the account that joined the Telegram person, and its app. */
      person?: { telegramId: string; key: string; surface: string; keys: string[]; alreadyLinked: boolean };
    }
  | { ok: false; refused: RedeemRefusal };

/**
 * Redeem a link code where it is typed — THE one redemption, for both
 * scopes: check (`planHolonLink`), mark the code used, bind the presence to
 * the holon, seat its key(s) in the holon's members log.
 *
 * Ports, because the bot holds the store and the signer:
 *   bind      persist a group binding (the chat bot's binding store). A
 *             person binding is kept here, in the shared link namespace,
 *             where every bot finds it.
 *   seat      sign the keys into the holon's `_members` log — never founding
 *             (`syncMembersLog` with `founding: false`); returns the keys
 *             seated. A group's seat is its roster sync (all participants).
 *   maySeat   whether this bot's key may seat in that holon (it is an
 *             ambassador there). Asked for a person code BEFORE the code is
 *             spent: a bot that cannot sign into the Telegram person's holon
 *             refuses (`cannot-seat`) and the code stays usable on the other
 *             app. Absent = yes.
 */
export async function redeemHolonLink(
  db: LinkCodeDB,
  input: {
    code: string;
    secret: string;
    presence: LinkPresence;
    seat: (binding: ChatBinding, keys: string[]) => Promise<string[]>;
    bind?: (binding: ChatBinding) => Promise<void>;
    maySeat?: (holonId: string) => Promise<boolean>;
    now?: number;
    linkOptions?: LinkKeyOptions;
  },
): Promise<HolonLinkResult> {
  const now = input.now ?? Date.now();
  const record = await findLinkCode(db, input.code, input.secret);
  const plan = planHolonLink({ record, presence: input.presence, now });
  if (!plan.ok || !record) return plan.ok ? { ok: false, refused: 'unknown-code' } : plan;
  const { holonId, binding, person } = plan;

  if (person) {
    const owner = await personOfAccount(db, person.surface, person.key);
    if (owner && owner !== person.telegramId) return { ok: false, refused: 'linked-elsewhere' };
    if (input.maySeat && !(await input.maySeat(holonId).catch(() => false))) return { ok: false, refused: 'cannot-seat' };
  }

  // Used first: a second redemption racing this one finds it spent.
  await storeLinkCode(db, markLinkCodeUsed(record, binding.id, now));
  if (person) await db.put(LINK_CODES_NAMESPACE, PERSON_BINDINGS_LENS, binding);
  else await input.bind?.(binding);
  const seated = await input.seat(binding, plan.keys);
  const source = record.sourceProvider;
  if (!person) return { ok: true, scope: 'group', holonId, source, binding, seated };

  // The projection every reader of "same person" folds (attestation, resolver,
  // the Telegram bot's roster sync, which keeps the seat while it is listed).
  const tg = input.presence.scope === 'person' ? input.presence.telegramUser : undefined;
  const user: TelegramUserLike = tg && String(tg.id) === person.telegramId ? tg : { id: person.telegramId };
  const before = linkedKeysOf((await db.get(person.telegramId, 'users', person.telegramId).catch(() => null)) as UserProfile | null);
  // The link path reads and writes the personal holon's `users` record only.
  const keys = await linkUserKey(db as UserDB, user, person.key, input.linkOptions);
  return {
    ok: true,
    scope: 'person',
    holonId,
    source,
    binding,
    seated,
    person: { ...person, keys, alreadyLinked: before.includes(person.key) },
  };
}
