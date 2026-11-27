// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { bytesToHex } from '@noble/hashes/utils';
import { deriveIdentityProviderKey, deriveShiftCoordinatorKey, deriveTelegramNostrKey } from '../auth/derive.js';
import { createIdentityContext, remoteSignerFromBunker, remoteSignerFromSecretKey, signerFromSecretKey } from './signers.js';
import { createHoloSphere } from './factory.js';

const template = { kind: 1, created_at: 1_700_000_000, tags: [] as string[][], content: 'hi' };

describe('signerFromSecretKey', () => {
  it('signs verifiable events under the matching pubkey', () => {
    const sk = generateSecretKey();
    const signer = signerFromSecretKey(bytesToHex(sk));
    expect(signer.pubkey).toBe(getPublicKey(sk));
    const event = signer.sign(template);
    expect(event.pubkey).toBe(signer.pubkey);
    expect(verifyEvent(event)).toBe(true);
  });

  it('rejects a malformed key', () => {
    expect(() => signerFromSecretKey('not-hex')).toThrow();
    expect(() => signerFromSecretKey('ab'.repeat(16))).toThrow();
  });
});

describe('createIdentityContext', () => {
  const secret = 'a-sufficiently-long-derivation-secret';

  it('member signer matches the frozen telegram derivation', () => {
    const ctx = createIdentityContext({ derivationSecret: secret });
    const expected = deriveTelegramNostrKey(42, secret).publicKey;
    expect(ctx.memberPubkey(42)).toBe(expected);
    const event = ctx.memberSigner('42')!.sign(template);
    expect(event.pubkey).toBe(expected);
    expect(verifyEvent(event)).toBe(true);
  });

  it('provider signer matches the identity-provider derivation', () => {
    const ctx = createIdentityContext({ derivationSecret: secret });
    expect(ctx.providerPubkey()).toBe(deriveIdentityProviderKey(secret).publicKey);
    expect(verifyEvent(ctx.providerSigner()!.sign(template))).toBe(true);
  });

  it('coordinator signer matches the shift-coordinator derivation, distinct from the provider', () => {
    const ctx = createIdentityContext({ derivationSecret: secret });
    expect(ctx.coordinatorPubkey()).toBe(deriveShiftCoordinatorKey(secret).publicKey);
    expect(ctx.coordinatorPubkey()).not.toBe(ctx.providerPubkey());
    expect(verifyEvent(ctx.coordinatorSigner()!.sign(template))).toBe(true);
    expect(createIdentityContext({}).coordinatorSigner()).toBeNull();
  });

  it('degrades to null without a secret', () => {
    const ctx = createIdentityContext({});
    expect(ctx.memberSigner(42)).toBeNull();
    expect(ctx.memberPubkey(42)).toBeNull();
    expect(ctx.providerSigner()).toBeNull();
    expect(ctx.providerPubkey()).toBeNull();
  });
});

describe('remote signers', () => {
  it('remoteSignerFromSecretKey signs and NIP-44s like the key itself', async () => {
    const sk = generateSecretKey();
    const peerSk = generateSecretKey();
    const r = remoteSignerFromSecretKey(bytesToHex(sk));
    expect(r.pubkey).toBe(getPublicKey(sk));
    expect(verifyEvent(await r.signEvent(template))).toBe(true);
    const ct = await r.nip44Encrypt(getPublicKey(peerSk), 'hello');
    expect(await remoteSignerFromSecretKey(peerSk).nip44Decrypt(r.pubkey, ct)).toBe('hello');
  });

  it('remoteSignerFromBunker connects, checks the session pubkey and forwards calls', async () => {
    const userSk = generateSecretKey();
    const local = remoteSignerFromSecretKey(userSk);
    const seen: string[] = [];
    const fake = {
      connect: async () => {
        seen.push('connect');
      },
      getPublicKey: async () => local.pubkey,
      signEvent: local.signEvent,
      nip44Encrypt: local.nip44Encrypt,
      nip44Decrypt: local.nip44Decrypt,
      close: async () => {
        seen.push('close');
      },
    };
    const signerPk = getPublicKey(generateSecretKey());
    const bunker = `bunker://${signerPk}?relay=ws%3A%2F%2F127.0.0.1%3A1&secret=abc`;
    let pointer: unknown = null;
    const r = await remoteSignerFromBunker({
      bunker,
      expectPubkey: local.pubkey,
      createClient: (_sk, bp) => {
        pointer = bp;
        return fake;
      },
    });
    expect(pointer).toEqual({ pubkey: signerPk, relays: ['ws://127.0.0.1:1'], secret: 'abc' });
    expect(r.pubkey).toBe(local.pubkey);
    expect(r.clientSecretKey).toHaveLength(32);
    expect((await r.signEvent(template)).pubkey).toBe(local.pubkey);
    expect(seen).toEqual(['connect']);
    await expect(remoteSignerFromBunker({ bunker, expectPubkey: signerPk, createClient: () => fake })).rejects.toThrow(/different key/);
    await expect(remoteSignerFromBunker({ bunker: 'nope', createClient: () => fake })).rejects.toThrow(/bunker/);
  });

  it('createHoloSphere signs through a remote signer and never holds the key', async () => {
    const sk = generateSecretKey();
    const hs = createHoloSphere({ appName: 'remote-test', signer: remoteSignerFromSecretKey(sk), store: { adapter: 'memory' }, enforce: false });
    try {
      await hs.ready();
      expect((hs as unknown as { _privateKey: unknown })._privateKey).toBeNull();
      expect(hs.currentPubkey).toBe(getPublicKey(sk));
      await hs.put('h1', 'quests', { id: 'q1', title: 'x' });
      const [ev] = hs.store.getEvents('h1', 'quests', 'q1');
      expect(ev.pubkey).toBe(getPublicKey(sk));
    } finally {
      await hs.close();
    }
  });
});
