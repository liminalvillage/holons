// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `settings.site`: the holon's public website, the key its agent listens on,
// and the meeting place it shows itself at (./meeting.ts). It is a guarded settings field (holosphere `GUARDED_SETTINGS_FIELDS`):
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
  return { ...(url ? { url } : {}), ...(agent ? { agent } : {}), ...(meeting ? { meeting } : {}) };
}

/** The key that speaks for the holon's site, or null. */
export const siteAgentOf = (settings: unknown): string | null => normalizeSiteSettings(settings).agent ?? null;

/** Declare the holon's website and agent (an ambassador's key must sign). Fields not given keep their value. */
export async function saveSiteSettings(hs: HoloSphere, holon: string, site: SiteSettings, current: unknown): Promise<SiteSettings> {
  const next = normalizeSiteSettings({ [SITE_FIELD]: { ...normalizeSiteSettings(current), ...site } });
  if (site.url && !next.url) throw new Error('The site address must be an http or https URL.');
  if (site.agent && !next.agent) throw new Error('The agent must be a public key (64 hex characters).');
  if (site.meeting && !next.meeting) throw new Error('A meeting place is named with 3 to 64 lowercase letters, digits and dashes.');
  await patchSettings(hs, holon, { [SITE_FIELD]: next });
  return next;
}
