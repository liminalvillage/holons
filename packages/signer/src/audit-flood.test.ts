// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The bunker answers kind-24133 requests from ANY key (the tenant relay lets
// strangers reach the signer), so what a stranger sends must not grow the
// audit log without bound.

import { describe, it, expect } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { createSecretCustody, parseBunkerUrl, withRotation } from '@holons/core/auth';
import { createSignerService } from './service.js';
import { createMemoryStore } from './store.js';

function setup() {
  const store = createMemoryStore();
  const service = createSignerService({
    store,
    custody: withRotation(createSecretCustody({ secret: 'kek-for-tests', keyId: 'kek:test' })),
    bunkerSecretKey: generateSecretKey(),
    relays: ['ws://127.0.0.1:1'],
    now: () => Date.UTC(2026, 10, 1),
  });
  return { service, store };
}

const auditBytes = async (store: ReturnType<typeof createMemoryStore>) =>
  (await store.readAudit()).reduce((n, e) => n + JSON.stringify(e).length, 0);

describe('signer audit log under a stranger flood', () => {
  it('does not record attacker-sized method names or kinds', async () => {
    const { service, store } = setup();
    const big = 'x'.repeat(100_000);
    await service.handle(getPublicKey(generateSecretKey()), { id: 'a', method: big, params: [] });
    // An authorized client asking for an absurd "kind".
    const client = generateSecretKey();
    const clientPk = getPublicKey(client);
    const auth = await service.authorize({ subject: 'email:a@x.test', clientPubkey: clientPk });
    const bp = parseBunkerUrl(auth.bunker)!;
    await service.handle(clientPk, { id: 'c', method: 'connect', params: [bp.pubkey, bp.secret!] });
    await service.handle(clientPk, { id: 'd', method: 'sign_event', params: [JSON.stringify({ kind: big, created_at: 1, tags: [], content: '' })] });
    expect(await auditBytes(store)).toBeLessThan(4_000);
  });

  it('records a bounded number of denials from unknown keys per minute', async () => {
    const { service, store } = setup();
    for (let i = 0; i < 2_000; i++) {
      await service.handle(getPublicKey(generateSecretKey()), { id: `r${i}`, method: 'sign_event', params: ['{}'] });
    }
    expect((await store.readAudit()).length).toBeLessThanOrEqual(200);
  });
});
