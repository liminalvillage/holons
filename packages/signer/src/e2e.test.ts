// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The whole path against an in-process relay: the web server's HMAC control
// call authorizes a browser-made client key, the "browser" connects with
// nostr-tools' BunkerSigner over kind-24133, and a HoloSphere signs and
// seals through it without ever holding the user key. Logout revokes it.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';
import { createSecretCustody, createSignerControlClient, deriveTelegramNostrKey, withRotation } from '@holons/core/auth';
import { createHoloSphere, remoteSignerFromBunker } from '@holons/core/holosphere';
// The plain-JS in-process test relay (NIP-01 + NIP-42) from the holosphere package.
import { startRelay } from '../../holosphere/spike/mini-relay.js';
import { startSigner, type RunningSigner } from './run.js';
import { createMemoryStore } from './store.js';

const API_SECRET = 's'.repeat(48);
const DERIVATION_SECRET = 'legacy-secret-e2e';

describe('NIP-46 signer end to end', () => {
  let relay: { url: string; close(): Promise<void>; events(): { kind: number; pubkey: string; tags: string[][] }[] };
  let signer: RunningSigner;
  const bunkerSk = generateSecretKey();

  beforeAll(async () => {
    if (typeof globalThis.WebSocket === 'undefined') useWebSocketImplementation(WebSocket);
    relay = await startRelay();
    signer = await startSigner(
      {
        bunkerSecretKey: bunkerSk,
        relays: [relay.url],
        apiSecret: API_SECRET,
        httpPort: 0,
        httpHost: '127.0.0.1',
        store: { kind: 'memory' },
        custody: withRotation(createSecretCustody({ secret: 'kek-e2e', keyId: 'kek:e2e' })),
        policy: {},
        keyCacheTtlMs: 0,
        importFrom: null,
      },
      { store: createMemoryStore(), log: () => {} },
    );
  });
  afterAll(async () => {
    await signer?.close();
    await relay?.close();
  });

  it('authorizes, connects, signs, seals and revokes', async () => {
    // Migration: the existing Telegram user keeps their npub.
    const legacy = deriveTelegramNostrKey('4242', DERIVATION_SECRET);
    await signer.service.importSubject('telegram:4242', legacy.privateKey);

    const control = createSignerControlClient({ url: signer.url, secret: API_SECRET, signerPubkey: getPublicKey(bunkerSk) });
    await expect(createSignerControlClient({ url: signer.url, secret: 'x'.repeat(40) }).ensure('telegram:4242')).rejects.toThrow(/bad signature/);

    // The browser makes a client key; the web server authorizes it.
    const clientSk = generateSecretKey();
    const auth = await control.authorize({ subject: 'telegram:4242', clientPubkey: getPublicKey(clientSk) });
    expect(auth.pubkey).toBe(legacy.publicKey);

    const remote = await remoteSignerFromBunker({ bunker: auth.bunker, clientSecretKey: clientSk, expectPubkey: legacy.publicKey });
    expect(remote.pubkey).toBe(legacy.publicKey);

    const hs = createHoloSphere({ appName: 'signer-e2e', signer: remote, relays: [relay.url], store: { adapter: 'memory' }, enforce: false });
    try {
      await hs.ready();
      await hs.put('-500', 'quests', { id: 'q1', title: 'signed remotely' });
      expect((await hs.get('-500', 'quests', 'q1'))?.title).toBe('signed remotely');
      await hs.privacy.lock({ holon: '-500', lens: 'quests', item: 'q1' });
      expect((await hs.get('-500', 'quests', 'q1'))?.title).toBe('signed remotely');
      const ours = relay.events().filter((e) => e.kind === 30078);
      expect(ours.length).toBeGreaterThan(0);
      for (const e of ours) expect(e.pubkey).toBe(legacy.publicKey);
      // Only kind 24133 travelled between the client key and the bunker.
      const nip46 = relay.events().filter((e) => e.kind === 24133);
      expect(nip46.some((e) => e.pubkey === getPublicKey(clientSk) && e.tags.some((t) => t[0] === 'p' && t[1] === getPublicKey(bunkerSk)))).toBe(true);
      expect(nip46.some((e) => e.pubkey === getPublicKey(bunkerSk))).toBe(true);

      const audit = await signer.service.readAudit({ subject: 'telegram:4242' });
      expect(audit.filter((x) => x.method === 'sign_event' && x.kind === 30078).length).toBeGreaterThan(0);

      // Logout: the web server revokes the session's client key.
      expect(await control.revoke({ subject: 'telegram:4242', clientPubkey: getPublicKey(clientSk) })).toEqual({ revoked: 1 });
      await expect(remote.signEvent({ kind: 30078, created_at: 1, tags: [], content: '' })).rejects.toThrow(/revoked/);

      // Offboarding by member key suspends the subject: no new session can be authorized.
      expect(await control.suspendPubkey(legacy.publicKey)).toEqual({ ok: true, revoked: 0 });
      await expect(control.authorize({ subject: 'telegram:4242', clientPubkey: getPublicKey(generateSecretKey()) })).rejects.toThrow(/suspended/);
      await expect(control.suspendPubkey('ab'.repeat(32))).rejects.toThrow(/unknown subject/);
    } finally {
      await hs.close();
      await remote.close?.();
    }
  }, 30000);
});
