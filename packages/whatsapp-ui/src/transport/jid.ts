// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * WhatsApp id plumbing (pure; no Baileys import so it tests without a
 * socket). WhatsApp addresses one person two ways: by phone number
 * (`<digits>[:device]@s.whatsapp.net`) and by LID (`<digits>[:device]@lid`),
 * a privacy id that newer groups use instead of the number. These helpers
 * fold both into the plain strings `@holons/core/sandbox` compares:
 *   - a phone number → its digits (`393331234567`)
 *   - a LID → `<digits>@lid`
 */
import type { ChatParticipant } from '@holons/core/sandbox';

export const GROUP_SERVER = 'g.us';
export const PN_SERVER = 's.whatsapp.net';
export const LID_SERVER = 'lid';

export interface ParsedJid {
  user: string;
  server: string;
  device?: number;
}

export function parseJid(jid: string | null | undefined): ParsedJid | null {
  if (!jid || typeof jid !== 'string') return null;
  const at = jid.indexOf('@');
  if (at <= 0) return null;
  const server = jid.slice(at + 1);
  const userPart = jid.slice(0, at);
  // `user_agent:device` (legacy) or `user:device`.
  const [userAgent, device] = userPart.split(':');
  const user = userAgent.split('_')[0];
  if (!user || !server) return null;
  return device !== undefined && /^\d+$/.test(device)
    ? { user, server, device: Number(device) }
    : { user, server };
}

export function isGroupJid(jid: string | null | undefined): boolean {
  return parseJid(jid)?.server === GROUP_SERVER;
}

/** The comparable id of a person's JID, or null for groups/broadcasts/garbage. */
export function personId(jid: string | null | undefined): string | null {
  const p = parseJid(jid);
  if (!p) return null;
  if (p.server === PN_SERVER || p.server === 'c.us') return phoneDigits(p.user);
  if (p.server === LID_SERVER)
    return /^\d+$/.test(p.user) ? `${p.user}@lid` : null;
  return null;
}

/** Digits of a phone number given as E.164 (`+39 351 …`), `0039…` or bare digits. */
export function phoneDigits(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = String(raw).replace(/[^\d]/g, '');
  if (String(raw).trim().startsWith('00')) digits = digits.replace(/^00/, '');
  return digits.length >= 6 && digits.length <= 15 ? digits : null;
}

/** A comma/semicolon separated list of E.164 numbers → set of digits. */
export function parsePhoneList(raw: string | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of String(raw ?? '').split(/[,;\n]+/)) {
    const d = phoneDigits(part);
    if (d) out.add(d);
  }
  return out;
}

/** Every comparable id among some JIDs (sender + its alternate, say). */
export function idsOf(...jids: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const j of jids) {
    const id = personId(j);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Shape of a Baileys group participant this module reads. */
export interface RawParticipant {
  id: string;
  lid?: string;
  phoneNumber?: string;
  notify?: string;
  name?: string;
  admin?: 'admin' | 'superadmin' | null;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
}

/**
 * A Baileys participant as a core `ChatParticipant`. The canonical id is the
 * LID when known (stable, and not a phone number), else the phone digits;
 * every other form is an alias.
 */
export function toChatParticipant(p: RawParticipant): ChatParticipant | null {
  const ids = idsOf(p.lid, p.id, p.phoneNumber);
  if (!ids.length) return null;
  const lid = ids.find(i => i.endsWith('@lid'));
  const id = lid ?? ids[0];
  const aliases = ids.filter(i => i !== id);
  const participant: ChatParticipant = {
    id,
    admin: Boolean(
      p.admin === 'admin' ||
      p.admin === 'superadmin' ||
      p.isAdmin ||
      p.isSuperAdmin
    ),
  };
  if (aliases.length) participant.aliases = aliases;
  const name = (p.notify || p.name || '').trim();
  if (name) participant.name = name;
  return participant;
}
