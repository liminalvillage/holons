// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The SHARED Business tier end to end, against a plain open relay (no
// gateway, no NIP-43): an org tenant on HOLONS_TENANT_RELAY=shared signs
// through the NIP-46 signer over that relay, every record it writes is
// sealed (the relay never holds the content), an invite works without a
// NIP-43 claim, and offboarding goes through the control API because there
// is no relay-side removal to follow.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';
import { createSecretCustody, createSignerControlClient, withRotation } from '@holons/core/auth';
import { createHoloSphere, remoteSignerFromBunker } from '@holons/core/holosphere';
import { createInvite, createOrganization, parseInviteLink, redeemInvite } from '@holons/core/org';
import { resolveTenant, tenantFactoryOptions } from '@holons/core/tenant';
import { startRelay } from '../../holosphere/spike/mini-relay.js';
import { signerConfigFromEnv } from './config.js';
import { startSigner, type RunningSigner } from './run.js';
import { createMemoryStore } from './store.js';

const API_SECRET = 's'.repeat(48);
const SECRET_TEXT = 'quarterly-layoffs-plan-do-not-leak';

describe('shared tier: sealed content, NIP-46 signer and no NIP-43 on an open relay', () => {
  let relay: { url: string; close(): Promise<void>; events(): { kind: number; pubkey: string; content: string; tags: string[][] }[] };
  let signer: RunningSigner;
  const bunkerSk = generateSecretKey();

  beforeAll(async () => {
    if (typeof globalThis.WebSocket === 'undefined') useWebSocketImplementation(WebSocket);
    relay = await startRelay();
    const cfg = signerConfigFromEnv({
      SIGNER_NSEC: Buffer.from(bunkerSk).toString('hex'),
      SIGNER_API_SECRET: API_SECRET,
      SIGNER_KEK_SECRET: 'kek-shared-tier',
      SIGNER_STORE: 'memory',
      SIGNER_RELAYS: relay.url,
      HOLONS_TENANT_RELAY: 'shared',
    });
    expect(cfg.relayPubkey).toBeNull(); // no NIP-43 removal follower
    signer = await startSigner(
      { ...cfg, httpPort: 0, custody: withRotation(createSecretCustody({ secret: 'kek-shared-tier', keyId: 'kek:shared' })) },
      { store: createMemoryStore(), log: () => {} },
    );
  });
  afterAll(async () => {
    await signer?.close();
    await relay?.close();
  });

  it('seals every record, invites without a claim, and offboards through the control API', async () => {
    const env = { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLONS_TENANT_RELAY: 'shared', HOLOSPHERE_RELAYS: relay.url };
    const profile = resolveTenant({ env });
    expect(profile).toMatchObject({ relayMode: 'shared', sealByDefault: true, relays: [relay.url] });
    const factory = tenantFactoryOptions({ env });

    const control = createSignerControlClient({ url: signer.url, secret: API_SECRET, signerPubkey: getPublicKey(bunkerSk) });
    const clientSk = generateSecretKey();
    const subject = 'email:owner@acme.example';
    const auth = await control.authorize({ subject, clientPubkey: getPublicKey(clientSk) });
    const remote = await remoteSignerFromBunker({ bunker: auth.bunker, clientSecretKey: clientSk, expectPubkey: auth.pubkey });

    const hs = createHoloSphere({ appName: 'shared-tier-e2e', signer: remote, store: { adapter: 'memory' }, ...factory });
    const guest = createHoloSphere({ appName: 'shared-tier-e2e', privateKey: Buffer.from(generateSecretKey()).toString('hex'), store: { adapter: 'memory' }, ...factory });
    try {
      await hs.ready();
      const org = await createOrganization(hs, { name: 'Acme' });
      await hs.put(org.id, 'quests', { id: 'q1', title: SECRET_TEXT });
      expect((await hs.get(org.id, 'quests', 'q1'))?.title).toBe(SECRET_TEXT);

      // The relay is open and shared, yet it never holds the content.
      const ours = relay.events().filter((e) => e.kind === 30078 && e.pubkey === auth.pubkey);
      expect(ours.length).toBeGreaterThan(0);
      expect(relay.events().some((e) => e.content.includes(SECRET_TEXT))).toBe(false);
      // The metadata IS public: tags carry the holon and the lens.
      expect(ours.some((e) => e.tags.some((t) => t[0] === 'l' && t[1] === 'quests'))).toBe(true);
      // No NIP-43 traffic of any kind.
      expect(relay.events().some((e) => [28934, 28935, 28936, 8000, 8001, 13534].includes(e.kind))).toBe(false);

      // An invite carries no relay claim, and redeems over the open relay.
      const created = await createInvite(hs, org.id, { email: 'new@acme.example', role: 'member', baseUrl: 'https://app.example' });
      expect(created.claim).toBeNull();
      expect(created.link).not.toMatch(/claim=/);
      const parsed = parseInviteLink(created.link!)!;
      expect(parsed.claim).toBeUndefined();
      await redeemInvite(guest, parsed);

      // Offboarding: the signer suspends the key through the control API.
      expect(await control.suspendPubkey(auth.pubkey)).toMatchObject({ ok: true });
      await expect(control.authorize({ subject, clientPubkey: getPublicKey(generateSecretKey()) })).rejects.toThrow(/suspended/);
    } finally {
      await guest.close();
      await hs.close();
      await remote.close?.();
    }
  }, 60000);
});
