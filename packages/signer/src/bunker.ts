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
  log?: (msg: string) => void;
}

export interface Bunker {
  readonly pubkey: string;
  close(): Promise<void>;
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

  return {
    pubkey,
    async close() {
      sub.close();
      pool.close(relays);
    },
  };
}
