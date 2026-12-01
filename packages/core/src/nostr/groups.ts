// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// NIP-29 relay-based groups, holon-authored. A holon IS a group: group id =
// holon id (the `h` tag HoloSphere already stamps). relay.holons.io (strfry)
// does not implement NIP-29, so the HOLON KEY publishes the state events a
// NIP-29 relay would sign — 39000 metadata, 39001 admins, 39002 members —
// and the moderation events an ambassador would send (9000 put-user, 9001
// remove-user); members publish their own 9021 join / 9022 leave requests.
// Consumers trust these from the holon's pubkey, which is the same trust root
// the reverse sync uses. A real NIP-29 relay can take over later unchanged.

import type { EventTemplate, ProjectionCtx } from './types.js';
import { HOLONS_ORIGIN_TAG, nowOf } from './tags.js';

export const GROUP_METADATA_KIND = 39000;
/** NIP-29 kind 39001 (the spec calls it "group admins"): the holon's ambassadors. */
export const GROUP_AMBASSADORS_KIND = 39001;
export const GROUP_MEMBERS_KIND = 39002;
export const GROUP_PUT_USER_KIND = 9000;
export const GROUP_REMOVE_USER_KIND = 9001;
export const GROUP_JOIN_REQUEST_KIND = 9021;
export const GROUP_LEAVE_REQUEST_KIND = 9022;

export interface GroupSettingsLike {
  name?: string;
  title?: string;
  /** The `about` fallback when the holon has no purpose gene. */
  description?: string;
  picture?: string | null;
  admin?: string;
  /** Holons: a holon readable by anyone on the relay. */
  isPublic?: boolean;
  [key: string]: unknown;
}

const base = (ctx: ProjectionCtx, holon: string): string[][] => [
  ['n', ctx.appName],
  [HOLONS_ORIGIN_TAG, 'group', holon, holon],
];

/**
 * The holon's `about`: its purpose gene's blurb (`@holons/core/dna`
 * `purposeAbout`, passed as `about`), else the settings description. Never a
 * settings field of its own: the about is derived, and never folded back.
 */
export function groupAbout(settings: GroupSettingsLike, about?: string | null): string {
  if (typeof about === 'string' && about.trim()) return about.trim();
  return typeof settings.description === 'string' ? settings.description.trim() : '';
}

/** 39000 — name/about/picture + public|private, open|closed. `about`: the purpose gene's blurb (see `groupAbout`). */
export function groupMetadataTemplate(ctx: ProjectionCtx, holon: string, settings: GroupSettingsLike, about?: string | null): EventTemplate {
  const tags: string[][] = [['d', holon], ...base(ctx, holon)];
  const name = settings.name || settings.title;
  if (typeof name === 'string' && name.trim()) tags.push(['name', name]);
  const text = groupAbout(settings, about);
  if (text) tags.push(['about', text]);
  if (typeof settings.picture === 'string' && /^https?:\/\//i.test(settings.picture)) tags.push(['picture', settings.picture]);
  tags.push([settings.isPublic === false ? 'private' : 'public']);
  tags.push(['closed']); // membership is granted by the holon (Telegram join), never self-served
  return { kind: GROUP_METADATA_KIND, created_at: nowOf(ctx), tags, content: '' };
}

/**
 * 39001 — the holon key, the settings ambassador (`settings.admin`, when their key resolves), and
 * `ambassadors`: keys seated as ambassadors in the holon's signed `_members` log (a
 * key-founded holon has no settings ambassador — its ambassadors ARE the log).
 */
export function groupAmbassadorsTemplate(ctx: ProjectionCtx, holon: string, settings: GroupSettingsLike, ambassadors: Iterable<string> = []): EventTemplate {
  const tags: string[][] = [['d', holon], ...base(ctx, holon), ['p', ctx.holonPubkey, 'admin']];
  const seen = new Set<string>([ctx.holonPubkey]);
  const ambassador = typeof settings.admin === 'string' ? settings.admin.replace(/^@/, '') : '';
  const pk = ambassador ? ctx.pubkeyFor?.(ambassador) : undefined;
  if (pk && !seen.has(pk)) {
    seen.add(pk);
    tags.push(['p', pk, 'admin']);
  }
  for (const a of [...new Set([...ambassadors].map((k) => String(k).toLowerCase()))].sort()) {
    if (!/^[0-9a-f]{64}$/.test(a) || seen.has(a)) continue;
    seen.add(a);
    tags.push(['p', a, 'admin']);
  }
  return { kind: GROUP_AMBASSADORS_KIND, created_at: nowOf(ctx), tags, content: '' };
}

/** 39002 — every member whose key resolves, sorted for a stable state hash. */
export function groupMembersTemplate(ctx: ProjectionCtx, holon: string, memberIds: Array<string | number>): EventTemplate {
  const pks = new Set<string>();
  for (const id of memberIds) {
    const pk = ctx.pubkeyFor?.(id);
    if (pk) pks.add(pk);
  }
  const tags: string[][] = [['d', holon], ...base(ctx, holon), ...[...pks].sort().map((pk) => ['p', pk])];
  return { kind: GROUP_MEMBERS_KIND, created_at: nowOf(ctx), tags, content: '' };
}

/** Stable fingerprint of a group state template (tags only), for change detection. */
export function groupStateHash(t: EventTemplate): string {
  return JSON.stringify(t.tags.filter((x) => x[0] !== 'n'));
}

export function groupPutUserTemplate(ctx: ProjectionCtx, holon: string, pubkey: string, role: 'member' | 'admin' = 'member'): EventTemplate {
  return { kind: GROUP_PUT_USER_KIND, created_at: nowOf(ctx), tags: [['h', holon], ['p', pubkey, role], ...base(ctx, holon)], content: '' };
}

export function groupRemoveUserTemplate(ctx: ProjectionCtx, holon: string, pubkey: string): EventTemplate {
  return { kind: GROUP_REMOVE_USER_KIND, created_at: nowOf(ctx), tags: [['h', holon], ['p', pubkey], ...base(ctx, holon)], content: '' };
}

/** The `i` tag value a join request claims a Telegram identity with (NIP-39 spelling). */
export const TELEGRAM_CLAIM_PREFIX = 'telegram:';

/** The tag a join request names the DNA version the person agreed to with: `['dna', <64 hex>]`. */
export const DNA_TAG = 'dna';

/**
 * 9021/9022 — signed by the member. `telegramId` adds an `i` tag claiming
 * that Telegram user: a claim only, proven by whoever holds the derivation
 * secret (the key a Telegram login derives is the one that signed this).
 * `dna` (the holon's DNA hash, 64 hex) adds `['dna', hash]`: the person's
 * signed statement that they agree to that version of the holon's DNA.
 */
export function groupJoinRequestTemplate(ctx: ProjectionCtx, holon: string, reason = '', telegramId?: string | number, dna?: string | null): EventTemplate {
  const tags: string[][] = [['h', holon], ...base(ctx, holon)];
  const tg = telegramId === undefined || telegramId === null ? '' : String(telegramId);
  if (/^\d{1,20}$/.test(tg)) tags.push(['i', `${TELEGRAM_CLAIM_PREFIX}${tg}`]);
  if (typeof dna === 'string' && /^[0-9a-f]{64}$/i.test(dna)) tags.push([DNA_TAG, dna.toLowerCase()]);
  return { kind: GROUP_JOIN_REQUEST_KIND, created_at: nowOf(ctx), tags, content: reason };
}

export function groupLeaveRequestTemplate(ctx: ProjectionCtx, holon: string): EventTemplate {
  return { kind: GROUP_LEAVE_REQUEST_KIND, created_at: nowOf(ctx), tags: [['h', holon], ...base(ctx, holon)], content: '' };
}

/**
 * The full holon-authored group state for one holon. `members` = ids from the
 * `users` lens (or member pubkeys, with an identity `pubkeyFor`); `ambassadors` =
 * extra ambassador keys from the signed `_members` log; `about` = the purpose
 * gene's blurb (see `groupAbout`). Hosts publish these
 * (signed with the holon key) whenever the hash changes — see the bot's group
 * publisher and `@holons/core/holons` `publishGroupState`.
 */
export function buildGroupState(
  ctx: ProjectionCtx,
  holon: string,
  settings: GroupSettingsLike,
  memberIds: Array<string | number>,
  ambassadors: Iterable<string> = [],
  about?: string | null,
): EventTemplate[] {
  return [
    groupMetadataTemplate(ctx, holon, settings, about),
    groupAmbassadorsTemplate(ctx, holon, settings, ambassadors),
    groupMembersTemplate(ctx, holon, memberIds),
  ];
}

/** Read a 39002 (from a trusted author) back to a member pubkey list. */
export function parseGroupMembers(event: { kind: number; tags: string[][] }): string[] | null {
  if (event.kind !== GROUP_MEMBERS_KIND) return null;
  return event.tags.filter((t) => t[0] === 'p' && /^[0-9a-f]{64}$/i.test(t[1] ?? '')).map((t) => t[1].toLowerCase());
}
