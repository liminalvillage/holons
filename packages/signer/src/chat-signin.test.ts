// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Holons ID and the chat bots: a WhatsApp (or Signal) sign-in opens the key
// the bot already derives for that account, and the web gets the two chat
// sign-in keys from the signer, never the derivation secret.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { generateSecretKey } from 'nostr-tools/pure';
import {
  CHAT_LINK_CODE_CONTEXT,
  CHAT_LOGIN_SEAL_CONTEXT,
  chatLinkSecret,
  chatLoginSealKey,
  chatMemberSubject,
  createSecretCustody,
  custodyFromEnv,
  signerSharedCustody,
  withRotation,
} from '@holons/core/auth';
import { startControlServer } from './http.js';
import { createSignerService } from './service.js';
import { createMemoryStore } from './store.js';

const DERIVATION_SECRET = 'legacy-derivation-secret-for-tests';
/** What the WhatsApp bot derives from (chat-ui keys.ts: `custodyFromEnv`). */
const bot = custodyFromEnv({ NOSTR_DERIVATION_SECRET: DERIVATION_SECRET })!;

function setup(importProviders: string[] | null) {
  const store = createMemoryStore();
  const service = createSignerService({
    store,
    custody: withRotation(createSecretCustody({ secret: 'kek-for-tests', keyId: 'kek:test' })),
    bunkerSecretKey: generateSecretKey(),
    relays: ['ws://127.0.0.1:1'],
    ...(importProviders ? { importFrom: createSecretCustody({ secret: DERIVATION_SECRET }), importProviders } : {}),
  });
  return { service, store };
}

describe('a chat sign-in opens the key its groups know', () => {
  it('WhatsApp and Signal, when the import lists them', async () => {
    const { service, store } = setup(['telegram', 'whatsapp', 'signal']);
    const lid = '123456789012345@lid';
    const wa = await service.openAccount({ signIn: `whatsapp:${lid}` });
    if (!wa.ok) throw new Error(wa.reason);
    expect(wa.pubkey).toBe(bot.deriveKeySync!(chatMemberSubject('whatsapp', lid)).publicKey);
    expect((await store.getSubject(wa.account))!.origin).toBe('imported');
    const aci = '0f3c1a2b-0000-4000-8000-00000000abcd';
    const sg = await service.openAccount({ signIn: `signal:${aci}` });
    if (!sg.ok) throw new Error(sg.reason);
    expect(sg.pubkey).toBe(bot.deriveKeySync!(chatMemberSubject('signal', aci)).publicKey);
  });

  it('not when the import leaves them out', async () => {
    const { service, store } = setup(['telegram']);
    const wa = await service.openAccount({ signIn: 'whatsapp:1@lid' });
    if (!wa.ok) throw new Error(wa.reason);
    expect(wa.pubkey).not.toBe(bot.deriveKeySync!(chatMemberSubject('whatsapp', '1@lid')).publicKey);
    expect((await store.getSubject(wa.account))!.origin).toBe('random');
  });
});

describe('control API: the keys the web may hold', () => {
  const API_SECRET = 'a'.repeat(48);
  const servers: Server[] = [];
  const urls: Record<'with' | 'without', string> = { with: '', without: '' };

  beforeAll(async () => {
    for (const [name, providers] of [
      ['with', ['telegram', 'whatsapp']],
      ['without', null],
    ] as const) {
      const http = await startControlServer({ service: setup(providers as string[] | null).service, secret: API_SECRET, port: 0 });
      servers.push(http);
      const addr = http.address();
      urls[name] = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    }
  });
  afterAll(() => Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r())))));

  it('gives the two chat sign-in keys, the very ones the bot computes', async () => {
    const web = signerSharedCustody({ url: urls.with, secret: API_SECRET });
    expect(await chatLinkSecret(web)).toBe(await chatLinkSecret(bot));
    expect(await chatLoginSealKey(web)).toEqual(await chatLoginSealKey(bot));
  });

  it('nothing else, nothing without the secret, nothing unsigned', async () => {
    const ask = async (url: string, context: string, secret = API_SECRET) => {
      const { signControlRequest } = await import('@holons/core/auth');
      const body = JSON.stringify({ context });
      const res = await fetch(`${url}/v1/shared-key`, {
        method: 'POST',
        headers: { authorization: signControlRequest({ secret, method: 'POST', path: '/v1/shared-key', body }) },
        body,
      });
      return { status: res.status, body: (await res.json()) as { key?: string; error?: string } };
    };
    expect((await ask(urls.with, CHAT_LOGIN_SEAL_CONTEXT)).body.key).toMatch(/^[0-9a-f]{64}$/);
    // A row's key-encryption context, or anything else, is not shared.
    expect(await ask(urls.with, 'account:' + '0'.repeat(32))).toEqual({ status: 400, body: { error: 'signer: that key is not shared' } });
    expect((await ask(urls.without, CHAT_LINK_CODE_CONTEXT)).body.error).toMatch(/no derivation secret/);
    expect((await ask(urls.with, CHAT_LINK_CODE_CONTEXT, 'b'.repeat(48))).status).toBe(401);
  });
});
