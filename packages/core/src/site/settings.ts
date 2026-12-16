// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `settings.site`: the holon's public website, the key its agent listens on,
// the meeting place it shows itself at (./meeting.ts), and the group chat
// where people can talk with it. It is a guarded settings field (holosphere `GUARDED_SETTINGS_FIELDS`):
// only an ambassador's word counts, or any member could point visitors, and
// other organizations' agents, at themselves.

import type { HoloSphere } from 'holosphere';
import { patchSettings } from '../settings/persistence.js';

export const SITE_FIELD = 'site';

export interface SiteSettings {
  url?: string;
  agent?: string;
  /** A meeting place (see `meetingName`): the holon shows itself to, and reads, the others there. */
  meeting?: string;
  /** Its group chat, for people (see `chatLink`): a Telegram invite link, say. */
  chat?: string;
}

const HEX64 = /^[0-9a-f]{64}$/i;

function webUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href.replace(/\/$/, '') : undefined;
  } catch {
    return undefined;
  }
}

/** What `saveSiteSettings` says of a chat link `chatLink` refuses. */
export const CHAT_LINK_RULE = "The chat must be a group's invite link, like https://t.me/+AbCd…, or a public chat address.";

const TELEGRAM = /(^|\.)(t\.me|telegram\.me|telegram\.dog)$/;
const USERNAME = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;

/**
 * A group chat's public link, or undefined. https only. On Telegram only an
 * invite link (`/+hash`, `/joinchat/hash`) or a public chat's address
 * (`/name`), with nothing after it: never a bot's `?start=` link, which can
 * carry a claim or a login, nor a members-only `/c/<id>` link. Every Telegram
 * host spelling (`telegram.me`, `www.t.me`, `t.me.`, `name.t.me`) is held to
 * the same rule and written as `https://t.me/…`. What people paste works too:
 * `@name`, and an address without `https://`.
 */
export function chatLink(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  let s = v.trim();
  if (s.startsWith('@')) s = USERNAME.test(s.slice(1)) ? `https://t.me/${s.slice(1)}` : '';
  else if (s && !/^[a-z][a-z0-9+.-]*:/i.test(s)) s = /^[^/]+\.[^/]+/.test(s) ? `https://${s}` : '';
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return undefined;
  const host = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (TELEGRAM.test(host)) {
    if (u.search || u.hash) return undefined;
    const path = u.pathname.replace(/\/$/, '');
    const sub = host.replace(TELEGRAM, '');
    // `name.t.me` is the public chat `name`, and nothing else.
    if (sub) return !path && USERNAME.test(sub) ? `https://t.me/${sub}` : undefined;
    const ok = /^\/\+[\w-]{4,64}$/.test(path) || /^\/joinchat\/[\w-]{3,64}$/.test(path) || (USERNAME.test(path.slice(1)) && path !== '/joinchat');
    return ok ? `https://t.me${path}` : undefined;
  }
  return webUrl(u.href);
}

/** A meeting place's name as compared: lowercase letters, digits and dashes, 3 to 64 of them; undefined for anything else. */
export function meetingName(v: unknown): string | undefined {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(s) ? s : undefined;
}

/** The `site` field of a settings document; anything malformed is left out. */
export function normalizeSiteSettings(settings: unknown): SiteSettings {
  const raw = (settings as Record<string, unknown> | null | undefined)?.[SITE_FIELD] as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== 'object') return {};
  const url = webUrl(raw.url);
  const agent = typeof raw.agent === 'string' && HEX64.test(raw.agent) ? raw.agent.toLowerCase() : undefined;
  const meeting = meetingName(raw.meeting);
  const chat = chatLink(raw.chat);
  return { ...(url ? { url } : {}), ...(agent ? { agent } : {}), ...(meeting ? { meeting } : {}), ...(chat ? { chat } : {}) };
}

/** The key that speaks for the holon's site, or null. */
export const siteAgentOf = (settings: unknown): string | null => normalizeSiteSettings(settings).agent ?? null;

/** Declare the holon's website, agent, meeting place and chat (an ambassador's key must sign). Fields not given keep their value; `''` clears one. */
export async function saveSiteSettings(hs: HoloSphere, holon: string, site: SiteSettings, current: unknown): Promise<SiteSettings> {
  const next = normalizeSiteSettings({ [SITE_FIELD]: { ...normalizeSiteSettings(current), ...site } });
  if (site.url && !next.url) throw new Error('The site address must be an http or https URL.');
  if (site.agent && !next.agent) throw new Error('The agent must be a public key (64 hex characters).');
  if (site.meeting && !next.meeting) throw new Error('A meeting place is named with 3 to 64 lowercase letters, digits and dashes.');
  if (site.chat && !next.chat) throw new Error(CHAT_LINK_RULE);
  await patchSettings(hs, holon, { [SITE_FIELD]: next });
  return next;
}
