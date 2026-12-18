// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The smallest `ChatLoginReader`: one relay query per status poll, for a
// server that keeps no holosphere of its own (Holons ID). Which record to
// ask for, and how to read it back, is @holons/core/auth chat-login-wire.ts.
//
// It must read where the bots write: the same relays (HOLOSPHERE_RELAYS,
// default the community relays) and the same app name (HOLONS_APP, default
// "Holons"); `chatRelaysFromEnv` in core reads them.

import { SimplePool } from "nostr-tools/pool";
import type { Event } from "nostr-tools/pure";
import { relayRecordReader } from "@holons/core/auth";
import type { ChatLoginReader } from "./chat-login.js";

export interface ChatRelayReaderOptions {
  relays: string[];
  appName?: string;
  /** The bots' public keys, when the deployment pins them (CHAT_LOGIN_AUTHORS). */
  authors?: string[];
  /** How long one poll waits for the relays, ms. Default 4 s. */
  maxWaitMs?: number;
}

/** A reader over live relays (a shared pool: one socket per relay). */
export function chatLoginRelayReader(
  opts: ChatRelayReaderOptions,
): ChatLoginReader & { close(): void } {
  if (!opts.relays.length) throw new Error("chatLoginRelayReader: no relays");
  const pool = new SimplePool();
  const maxWait = opts.maxWaitMs ?? 4000;
  const reader = relayRecordReader({
    appName: opts.appName,
    authors: opts.authors,
    query: (filter) =>
      pool.querySync(opts.relays, filter, { maxWait }) as Promise<Event[]>,
  });
  return {
    get: reader.get,
    all: reader.all,
    close: () => pool.close(opts.relays),
  };
}

/** What a holosphere gives a reader: its own read, and a raw relay query. */
export interface ChatLoginHolosphere {
  get(holon: string, lens: string, key: string): Promise<unknown>;
  queryNostr?(filter: object): Promise<unknown[]>;
}

/**
 * A reader over a server's own holosphere (the web app, the kiosk), which
 * reaches relays a bare socket could not (a tenant's, with its sign-in to
 * them). `all` lists every author's record through the same connection, so
 * the confirmation is the one whose seal opens here too; the holosphere's
 * own read is kept as one more candidate.
 */
export function chatLoginHolosphereReader(
  hs: ChatLoginHolosphere,
  opts: { appName?: string; authors?: string[] } = {},
): ChatLoginReader {
  const get = (h: string, l: string, k: string) => hs.get(h, l, k);
  if (typeof hs.queryNostr !== "function") return { get };
  const wire = relayRecordReader({
    appName: opts.appName,
    authors: opts.authors,
    query: (filter) => hs.queryNostr!(filter) as Promise<Event[]>,
  });
  const pinned = !!opts.authors?.length;
  return {
    get,
    async all(h, l, k) {
      const found = await wire.all(h, l, k).catch(() => []);
      // Pinned to the bots' keys, nothing unpinned is added back.
      const own = pinned ? null : await get(h, l, k).catch(() => null);
      return own == null ? found : [...found, own];
    },
  };
}
