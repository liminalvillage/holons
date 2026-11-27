// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The NIP-46 wire: kind-24133 requests tagged `p=<SIGNER_PUBKEY>` arrive on
// the tenant relay, NIP-44-encrypted between the client key and the bunker
// key; each answer goes back as a kind-24133 event tagged `p=<client>`.
// The bunker authenticates to the relay (NIP-42) as itself.

import { finalizeEvent, type Event } from 'nostr-tools/pure';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import { v2 as nip44 } from 'nostr-tools/nip44';
import { NIP46_KIND } from '@holons/core/auth';
import type { SignerService } from './service.js';

export interface BunkerOptions {
  service: SignerService;
  bunkerSecretKey: Uint8Array;
  /** Defaults to the service's relays. */
  relays?: string[];
  /** Answer NIP-42 challenges as the bunker key (default true). */
  auth?: boolean;
  /**
   * NIP-43 offboarding: the tenant relay's own key (NIP-11 `self`). When the
   * relay publishes kind 8001 (member removed) for a key, every client
   * authorized for that key's subject is revoked, so a removed member's open
   * tabs stop signing at once. `undefined` = discover it from each relay's
   * NIP-11 document (when it lists NIP-43); `null` = off.
   */
  relayPubkey?: string | null;
  log?: (msg: string) => void;
}

export interface Bunker {
  readonly pubkey: string;
  close(): Promise<void>;
}

/** NIP-43 member-removed event (relay-signed). */
const NIP43_REMOVE_KIND = 8001;

/** A relay's own key from its NIP-11 document, when it speaks NIP-43; else null. */
async function nip43RelayKey(url: string): Promise<string | null> {
  try {
    const res = await fetch(url.replace(/^ws/, 'http'), {
      headers: { accept: 'application/nostr+json' },
      signal: AbortSignal.timeout(3000),
    });
    const info = (await res.json()) as { self?: unknown; supported_nips?: unknown };
    const self = typeof info.self === 'string' ? info.self.toLowerCase() : '';
    const nips = Array.isArray(info.supported_nips) ? info.supported_nips.map(Number) : [];
    return /^[0-9a-f]{64}$/.test(self) && nips.includes(43) ? self : null;
  } catch {
    return null;
  }
}

let wsReady: Promise<void> | null = null;
async function ensureWebSocket(): Promise<void> {
  if (typeof globalThis.WebSocket !== 'undefined') return;
  wsReady ??= import('ws').then(({ default: WS }) => useWebSocketImplementation(WS));
  return wsReady;
}

/** Start listening for NIP-46 requests. */
export async function startBunker(opts: BunkerOptions): Promise<Bunker> {
  await ensureWebSocket();
  const { service } = opts;
  const relays = opts.relays ?? [...service.relays];
  if (!relays.length) throw new Error('signer: no relays to listen on (SIGNER_RELAYS)');
  const sk = opts.bunkerSecretKey;
  const pubkey = service.bunkerPubkey;
  const log = opts.log ?? (() => {});
  const pool = new SimplePool({ enableReconnect: true });
  const onauth = opts.auth === false ? undefined : async (t: { kind: number; created_at: number; tags: string[][]; content: string }) => finalizeEvent(t, sk);
  const seen = new Set<string>();
  const convKeys = new Map<string, Uint8Array>();
  const conv = (peer: string) => {
    let k = convKeys.get(peer);
    if (!k) {
      k = nip44.utils.getConversationKey(sk, peer);
      convKeys.set(peer, k);
      if (convKeys.size > 10_000) convKeys.delete(convKeys.keys().next().value as string);
    }
    return k;
  };

  async function onRequest(event: Event) {
    if (seen.has(event.id)) return;
    // A request is answered once and only while fresh: a replayed capture is dropped.
    if (Math.abs(Math.floor(Date.now() / 1000) - event.created_at) > 120) return;
    seen.add(event.id);
    if (seen.size > 20_000) seen.delete(seen.values().next().value as string);
    let req: unknown;
    try {
      req = JSON.parse(nip44.decrypt(event.content, conv(event.pubkey)));
    } catch {
      return; // not for us, or garbage: no answer (and no oracle)
    }
    const res = await service.handle(event.pubkey, req);
    if (!res) return;
    const reply = finalizeEvent(
      {
        kind: NIP46_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', event.pubkey]],
        content: nip44.encrypt(JSON.stringify(res), conv(event.pubkey)),
      },
      sk,
    );
    await Promise.any(pool.publish(relays, reply, onauth ? { onauth } : undefined)).catch((e) => log(`reply not published: ${e?.message ?? e}`));
  }

  const sub = pool.subscribe(
    relays,
    { kinds: [NIP46_KIND], '#p': [pubkey], since: Math.floor(Date.now() / 1000) - 10 },
    {
      onevent: (e) => {
        onRequest(e).catch((err) => log(`request failed: ${err?.message ?? err}`));
      },
      ...(onauth ? { onauth } : {}),
    },
  );
  log(`listening as ${pubkey} on ${relays.join(', ')}`);

  // NIP-43 offboarding: a relay-signed 8001 removal revokes that key's clients.
  const relayKeys = opts.relayPubkey === null ? [] : opts.relayPubkey ? [opts.relayPubkey.toLowerCase()]
    : (await Promise.all(relays.map(nip43RelayKey))).filter((k): k is string => !!k);
  const offboard = relayKeys.length
    ? pool.subscribe(
        relays,
        { kinds: [NIP43_REMOVE_KIND], authors: [...new Set(relayKeys)], since: Math.floor(Date.now() / 1000) },
        {
          onevent: (e) => {
            const removed = e.tags.find((t) => t[0] === 'p')?.[1]?.toLowerCase();
            if (!removed || !/^[0-9a-f]{64}$/.test(removed)) return;
            void (async () => {
              const subject = await service.subjectOf(removed);
              if (!subject) return;
              const { revoked } = await service.revoke({ subject, all: true });
              log(`relay removed ${removed.slice(0, 12)}…: ${revoked} client(s) revoked`);
            })().catch((err) => log(`offboarding failed: ${err?.message ?? err}`));
          },
          ...(onauth ? { onauth } : {}),
        },
      )
    : null;
  if (offboard) log(`following NIP-43 removals from relay key(s) ${relayKeys.map((k) => k.slice(0, 12) + '…').join(', ')}`);

  return {
    pubkey,
    async close() {
      offboard?.close();
      sub.close();
      pool.close(relays);
    },
  };
}
