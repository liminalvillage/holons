// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Where a chat sign-in confirmation sits on the relays, for a server that
// reads it without a holosphere of its own (Holons ID).
//
// The bots write it with holosphere (`storeChatLogin`): a kind-30078 event
// tagged d=`__chatlinks__/chatLogins/<id>`, h=`__chatlinks__`,
// l=`chatLogins` and n=<app name> (HOLONS_APP, default "Holons"), content the
// record as JSON. Every author may write there; what makes a record true is
// its seal (`openChatLogin`), not who signed the event.

import { verifyEvent, type Event } from 'nostr-tools/pure';
import { LINK_CODES_NAMESPACE } from '../sandbox/linkCode.js';
import { CHAT_LOGIN_LENS } from './chat-login.js';
import { resolveRelays } from '../holosphere/relays.js';

/** The holosphere record kind. */
export const HOLOSPHERE_RECORD_KIND = 30078;

/** The app name the bots write under when HOLONS_APP is not set. */
export const DEFAULT_HOLONS_APP = 'Holons';

/** The relay filter for one record of a holosphere namespace. */
export function holosphereRecordFilter(holon: string, lens: string, key: string, appName: string) {
  return { kinds: [HOLOSPHERE_RECORD_KIND], '#d': [`${holon}/${lens}/${key}`], '#n': [appName], limit: 20 };
}

/** The filter for a chat sign-in confirmation. */
export function chatLoginFilter(id: string, appName: string = DEFAULT_HOLONS_APP) {
  return holosphereRecordFilter(LINK_CODES_NAMESPACE, CHAT_LOGIN_LENS, id, appName);
}

/**
 * The record those events hold: the newest validly signed one, as holosphere
 * would read it. Null when there is none, or the newest is a deletion.
 */
export function recordOfEvents(events: readonly Event[], where: { holon: string; lens: string; key: string; appName: string }): unknown {
  const d = `${where.holon}/${where.lens}/${where.key}`;
  const tag = (e: Event, name: string) => e.tags.find((t) => t[0] === name)?.[1];
  let best: Event | null = null;
  for (const e of events) {
    if (e?.kind !== HOLOSPHERE_RECORD_KIND || tag(e, 'd') !== d || tag(e, 'n') !== where.appName) continue;
    if (best && e.created_at <= best.created_at) continue;
    if (!verifyEvent({ id: e.id, pubkey: e.pubkey, created_at: e.created_at, kind: e.kind, tags: e.tags, content: e.content, sig: e.sig })) continue;
    best = e;
  }
  if (!best) return null;
  try {
    const item = JSON.parse(best.content);
    return item && typeof item === 'object' && !item._deleted ? item : null;
  } catch {
    return null;
  }
}

/**
 * Every record those events hold, newest first: each validly signed one
 * that parses and is not a deletion. A relay keeps one such event per
 * author, so anyone may write beside the bot's; a caller that can tell its
 * own (a seal that opens) takes the first that is, and a stranger's record
 * neither hides nor replaces it.
 */
export function recordsOfEvents(events: readonly Event[], where: { holon: string; lens: string; key: string; appName: string }): unknown[] {
  const d = `${where.holon}/${where.lens}/${where.key}`;
  const tag = (e: Event, name: string) => e.tags.find((t) => t[0] === name)?.[1];
  const seen = new Set<string>();
  const out: { at: number; item: unknown }[] = [];
  for (const e of events) {
    if (e?.kind !== HOLOSPHERE_RECORD_KIND || tag(e, 'd') !== d || tag(e, 'n') !== where.appName) continue;
    if (seen.has(e.id)) continue;
    if (!verifyEvent({ id: e.id, pubkey: e.pubkey, created_at: e.created_at, kind: e.kind, tags: e.tags, content: e.content, sig: e.sig })) continue;
    seen.add(e.id);
    try {
      const item = JSON.parse(e.content);
      if (item && typeof item === 'object' && !item._deleted) out.push({ at: e.created_at, item });
    } catch {
      /* not a record */
    }
  }
  return out.sort((a, b) => b.at - a.at).map((r) => r.item);
}

/** How many events one read asks a relay for. */
export const RECORD_READ_LIMIT = 100;

/**
 * A reader over any way of asking relays for events: `get` (the newest
 * record, the shape `readChatLogin` takes) and `all` (every candidate,
 * newest first, for `openChatLoginAmong`). `authors` narrows the read to
 * the keys that write there (the deployment's bots), so nobody else's
 * events are even fetched.
 */
export function relayRecordReader(opts: {
  appName?: string;
  authors?: readonly string[];
  query: (filter: ReturnType<typeof holosphereRecordFilter> & { authors?: string[] }) => Promise<Event[]>;
}) {
  const appName = (opts.appName || '').trim() || DEFAULT_HOLONS_APP;
  const authors = (opts.authors ?? []).map((a) => String(a).trim().toLowerCase()).filter((a) => /^[0-9a-f]{64}$/.test(a));
  const ask = (holon: string, lens: string, key: string) =>
    opts.query({ ...holosphereRecordFilter(holon, lens, key, appName), limit: RECORD_READ_LIMIT, ...(authors.length ? { authors } : {}) });
  const mine = (events: Event[]) => (authors.length ? events.filter((e) => authors.includes(e?.pubkey)) : events);
  return {
    async get(holon: string, lens: string, key: string): Promise<unknown> {
      return recordOfEvents(mine(await ask(holon, lens, key)), { holon, lens, key, appName });
    },
    async all(holon: string, lens: string, key: string): Promise<unknown[]> {
      return recordsOfEvents(mine(await ask(holon, lens, key)), { holon, lens, key, appName });
    },
  };
}

/**
 * Where the bots of a deployment write, read from the variables they read:
 * HOLOSPHERE_RELAYS (default the community relays) and HOLONS_APP (or
 * APPNAME; default "Holons").
 */
export function chatRelaysFromEnv(e: Record<string, string | undefined>): { relays: string[]; appName: string; authors: string[] } {
  return {
    relays: resolveRelays(e.HOLOSPHERE_RELAYS),
    appName: (e.HOLONS_APP || e.APPNAME || '').trim() || DEFAULT_HOLONS_APP,
    // CHAT_LOGIN_AUTHORS: the bots' public keys (hex, comma-separated), when
    // the deployment pins them. Empty = any author, told apart by the seal.
    authors: String(e.CHAT_LOGIN_AUTHORS || '')
      .split(',')
      .map((a) => a.trim().toLowerCase())
      .filter((a) => /^[0-9a-f]{64}$/.test(a)),
  };
}
