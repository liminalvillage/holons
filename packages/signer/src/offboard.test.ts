// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// NIP-43 offboarding: when the tenant relay publishes kind 8001 (member
// removed) for a key, the signer revokes every client of that key's subject.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';
import { createSecretCustody, withRotation } from '@holons/core/auth';
import { remoteSignerFromBunker } from '@holons/core/holosphere';
import { startRelay } from '../../holosphere/spike/mini-relay.js';
import { startSigner, type RunningSigner } from './run.js';
import { createMemoryStore } from './store.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('NIP-43 offboarding', () => {
  let relay: { url: string; close(): Promise<void> };
  let signer: RunningSigner;
  const relaySk = generateSecretKey();
  const strangerSk = generateSecretKey();

  beforeAll(async () => {
    if (typeof globalThis.WebSocket === 'undefined') useWebSocketImplementation(WebSocket);
    relay = await startRelay();
    signer = await startSigner(
      {
        bunkerSecretKey: generateSecretKey(),
        relays: [relay.url],
        apiSecret: 's'.repeat(48),
        httpPort: 0,
        httpHost: '127.0.0.1',
        store: { kind: 'memory' },
        custody: withRotation(createSecretCustody({ secret: 'kek-offboard', keyId: 'kek:o' })),
        policy: {},
        keyCacheTtlMs: 0,
        importFrom: null,
        relayPubkey: getPublicKey(relaySk),
      },
      { store: createMemoryStore(), log: () => {} },
    );
  });
  afterAll(async () => {
    await signer?.close();
    await relay?.close();
  });

  it('a relay-signed 8001 revokes the removed key\'s clients; one from another key does not', async () => {
    const { pubkey } = await signer.service.ensureSubject('email:gone@example.test');
    const clientSk = generateSecretKey();
    const auth = await signer.service.authorize({ subject: 'email:gone@example.test', clientPubkey: getPublicKey(clientSk) });
    const remote = await remoteSignerFromBunker({ bunker: auth.bunker, clientSecretKey: clientSk, expectPubkey: pubkey });
    const pool = new SimplePool();
    const removal = (sk: Uint8Array) =>
      finalizeEvent({ kind: 8001, created_at: Math.floor(Date.now() / 1000) + 1, tags: [['-'], ['p', pubkey]], content: '' }, sk);
    try {
      await Promise.any(pool.publish([relay.url], removal(strangerSk)));
      await wait(300);
      await expect(remote.signEvent({ kind: 30078, created_at: 1, tags: [], content: '' })).resolves.toMatchObject({ pubkey });

      await Promise.any(pool.publish([relay.url], removal(relaySk)));
      let revoked = false;
      for (let i = 0; i < 40 && !revoked; i++) {
        await wait(100);
        revoked = (await signer.service.readAudit({ subject: 'email:gone@example.test' })).some((e) => e.method === 'revoke');
      }
      await expect(remote.signEvent({ kind: 30078, created_at: 2, tags: [], content: '' })).rejects.toThrow(/revoked/);
    } finally {
      pool.close([relay.url]);
      await remote.close?.();
    }
  }, 20000);
});
