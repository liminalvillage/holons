// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `settings.site`: the holon's public website and the key its agent listens
// on. It is a guarded settings field (holosphere `GUARDED_SETTINGS_FIELDS`):
// only an ambassador's word counts, or any member could point visitors, and
// other organizations' agents, at themselves.

import type { HoloSphere } from 'holosphere';
import { patchSettings } from '../settings/persistence.js';

export const SITE_FIELD = 'site';

export interface SiteSettings {
  url?: string;
  agent?: string;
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

/** The `site` field of a settings document; anything malformed is left out. */
export function normalizeSiteSettings(settings: unknown): SiteSettings {
  const raw = (settings as Record<string, unknown> | null | undefined)?.[SITE_FIELD] as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== 'object') return {};
  const url = webUrl(raw.url);
  const agent = typeof raw.agent === 'string' && HEX64.test(raw.agent) ? raw.agent.toLowerCase() : undefined;
  return { ...(url ? { url } : {}), ...(agent ? { agent } : {}) };
}

/** The key that speaks for the holon's site, or null. */
export const siteAgentOf = (settings: unknown): string | null => normalizeSiteSettings(settings).agent ?? null;

/** Declare the holon's website and agent (an ambassador's key must sign). Fields not given keep their value. */
export async function saveSiteSettings(hs: HoloSphere, holon: string, site: SiteSettings, current: unknown): Promise<SiteSettings> {
  const next = normalizeSiteSettings({ [SITE_FIELD]: { ...normalizeSiteSettings(current), ...site } });
  if (site.url && !next.url) throw new Error('The site address must be an http or https URL.');
  if (site.agent && !next.agent) throw new Error('The agent must be a public key (64 hex characters).');
  await patchSettings(hs, holon, { [SITE_FIELD]: next });
  return next;
}
