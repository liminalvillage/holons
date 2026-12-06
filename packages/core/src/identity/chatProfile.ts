// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A chat member's profile (WhatsApp, Signal): the name the chat shows and,
// where the transport gives one, a profile photo — written into the group
// holon's `users` record and published as the member's own kind 0, so every
// surface (kiosk, web, other Nostr clients) shows a name and a face instead
// of a short key.
//
// The bot only speaks for what it wrote. A record carries `nameSource:
// 'chat'` and the raw `chatName` it was derived from; once anybody edits the
// name (the member, through any surface) the record no longer matches that
// derivation and the chat name stops overwriting it. Pictures likewise: the
// bot owns `picture` only while it equals the `chatPicture` it set.

import { cleanName, normalizeId } from './ids.js';
import { mergeProfileContent, PROFILE_KIND, type ProfileMeta } from './profiles.js';

/** The `nameSource` of a `users` record whose name a chat bot wrote. */
export const CHAT_NAME_SOURCE = 'chat';

/** How long an unchanged profile goes before the bot checks the relays again. */
export const CHAT_PROFILE_RECHECK_MS = 24 * 60 * 60 * 1000;

export interface ChatNameParts {
  first_name: string;
  last_name?: string;
}

const hasWord = (s: string) => /[\p{L}\p{N}]/u.test(s);
/** A phone number is never a name — and never published. */
const phoneLike = (s: string) => /^[+\d\s().\-–]+$/.test(s) && (s.match(/\d/g)?.length ?? 0) >= 5;

/**
 * A chat display name → first and last name: split at the first whitespace,
 * trimmed. Words with no letter or digit at either end (an emoji, a dash) are
 * dropped; a name that is only such words, empty, or a phone number is none.
 */
export function chatNameParts(display: unknown): ChatNameParts | null {
  const s = cleanName(display, 128);
  if (!s || phoneLike(s)) return null;
  const words = s.split(' ');
  while (words.length && !hasWord(words[0])) words.shift();
  while (words.length && !hasWord(words[words.length - 1])) words.pop();
  if (!words.length) return null;
  const [first, ...rest] = words;
  const last = rest.join(' ').trim();
  return last ? { first_name: first, last_name: last } : { first_name: first };
}

/** What a chat member's kind 0 says. */
export interface ChatProfileContent {
  name: string;
  display_name: string;
  picture?: string;
}

const isHttpsUrl = (v: unknown): v is string => typeof v === 'string' && /^https:\/\/\S+$/i.test(v.trim());
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The kind-0 content for a `users` record: its whole name, and its picture when hosted. Null without a name. */
export function chatProfileContent(record: unknown): ChatProfileContent | null {
  if (!record || typeof record !== 'object') return null;
  const r = record as Record<string, unknown>;
  const display = cleanName([str(r.first_name), str(r.last_name)].filter(Boolean).join(' '), 128);
  if (!display) return null;
  const out: ChatProfileContent = { name: display, display_name: display };
  if (isHttpsUrl(r.picture)) out.picture = r.picture.trim();
  return out;
}

export interface ChatProfileInput {
  /** The member's pubkey (the `users` record id). */
  pubkey: string;
  /** The name the chat shows for them, if any. */
  chatName?: string | null;
  /** Their hosted photo URL; null = the chat shows none; undefined = not known (left alone). */
  picture?: string | null;
  /** Their current `users` record in the holon, if any. */
  record?: unknown;
}

export interface ChatProfilePlan {
  /** The record to write, or null when nothing changed. */
  record: Record<string, unknown> | null;
  /** What their kind 0 should say (from the record as it will be), null without a name. */
  content: ChatProfileContent | null;
}

const sameNames = (r: Record<string, unknown>, parts: ChatNameParts | null) =>
  !!parts && str(r.first_name) === parts.first_name && str(r.last_name) === (parts.last_name ?? '');

/** Whether the record's name is one a chat bot wrote and nobody edited since. */
function botOwnsName(r: Record<string, unknown> | null, chatName: string): boolean {
  if (!r || (!str(r.first_name) && !str(r.last_name))) return true;
  if (r.nameSource === CHAT_NAME_SOURCE) return sameNames(r, chatNameParts(r.chatName));
  // Records written before the marker: the bot put the whole chat name in
  // `first_name` and nothing else.
  return !r.nameSource && !str(r.last_name) && !!chatName && cleanName(r.first_name, 128) === chatName;
}

/**
 * The `users` record after a chat sync, and what the member's kind 0 should
 * say. The chat's name replaces only a name the bot wrote itself (and nobody
 * edited); the chat's photo replaces only a picture the bot set (or none).
 */
export function planChatProfile(input: ChatProfileInput): ChatProfilePlan {
  const pk = normalizeId(input.pubkey);
  const cur =
    input.record && typeof input.record === 'object' && !Array.isArray(input.record)
      ? (input.record as Record<string, unknown>)
      : null;
  const next: Record<string, unknown> = cur ? { ...cur } : { id: pk };
  if (next.id === undefined || next.id === null || next.id === '') next.id = pk;
  const chatName = cleanName(input.chatName, 128);
  const parts = chatNameParts(chatName);

  if (parts && botOwnsName(cur, chatName)) {
    next.first_name = parts.first_name;
    if (parts.last_name) next.last_name = parts.last_name;
    else delete next.last_name;
    next.nameSource = CHAT_NAME_SOURCE;
    next.chatName = chatName;
  }

  const ownsPicture = !cur || !str(cur.picture) || (!!str(cur.chatPicture) && cur.picture === cur.chatPicture);
  if (ownsPicture) {
    if (isHttpsUrl(input.picture)) {
      next.picture = input.picture.trim();
      next.chatPicture = next.picture;
    } else if (input.picture === null && cur && str(cur.chatPicture)) {
      delete next.picture;
      delete next.chatPicture;
    }
  }

  const fields = ['id', 'first_name', 'last_name', 'nameSource', 'chatName', 'picture', 'chatPicture'];
  const changed = cur
    ? fields.some((k) => next[k] !== cur[k])
    : fields.some((k) => k !== 'id' && next[k] !== undefined);
  return { record: changed ? next : null, content: chatProfileContent(next) };
}

/** A short fingerprint of what a kind 0 says, to tell a change from a repeat. */
export function chatProfileFingerprint(content: ChatProfileContent): string {
  return `${content.display_name}|${content.picture ?? ''}`;
}

/**
 * Whether a member's kind 0 is due a check: never checked, changed since, or
 * last checked `intervalMs` ago (the relays may have lost it).
 */
export function chatProfileDue(
  last: { fingerprint: string; at: number } | null | undefined,
  fingerprint: string,
  now: number,
  intervalMs: number = CHAT_PROFILE_RECHECK_MS,
): boolean {
  return !last || last.fingerprint !== fingerprint || now - last.at >= intervalMs;
}

/**
 * The kind 0 to sign for a chat member over what the relays hold, or null
 * when they already say it. The bot speaks for `display_name` and `picture`
 * (a picture only when it has one); `name` is set only when the profile has
 * none. Every other field another client set is kept.
 */
export function chatProfileEvent(
  current: ProfileMeta | null | undefined,
  content: ChatProfileContent,
  createdAt: number,
): { kind: number; created_at: number; tags: string[][]; content: string } | null {
  const raw = current?.raw ?? {};
  const hasName = typeof raw.name === 'string' && raw.name.trim() !== '';
  const patch: Record<string, string | undefined> = {
    name: hasName ? undefined : content.name,
    display_name: raw.display_name === content.display_name ? undefined : content.display_name,
    picture: !content.picture || raw.picture === content.picture ? undefined : content.picture,
  };
  if (current && Object.values(patch).every((v) => v === undefined)) return null;
  return {
    kind: PROFILE_KIND,
    created_at: createdAt,
    tags: [],
    content: JSON.stringify(mergeProfileContent(raw, patch)),
  };
}
