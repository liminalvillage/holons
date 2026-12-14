// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { bytesToHex } from '@noble/hashes/utils';
import { createSecretCustody } from '../auth/custody.js';
import { deriveIdentityProviderKey, deriveShiftCoordinatorKey, deriveTelegramNostrKey } from '../auth/derive.js';
import {
  createIdentityContext,
  remoteSignerFromBunker,
  remoteSignerFromNostrConnect,
  remoteSignerFromSecretKey,
  signerFromSecretKey,
} from './signers.js';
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
  const custody = createSecretCustody({ secret });

  it('member signer matches the frozen telegram derivation', async () => {
    const ctx = createIdentityContext({ custody });
    const expected = deriveTelegramNostrKey(42, secret).publicKey;
    expect(await ctx.memberPubkey(42)).toBe(expected);
    const event = (await ctx.memberSigner('42'))!.sign(template);
    expect(event.pubkey).toBe(expected);
    expect(verifyEvent(event)).toBe(true);
  });

  it('provider signer matches the identity-provider derivation', async () => {
    const ctx = createIdentityContext({ custody });
    expect(await ctx.providerPubkey()).toBe(deriveIdentityProviderKey(secret).publicKey);
    expect(verifyEvent((await ctx.providerSigner())!.sign(template))).toBe(true);
  });

  it('coordinator signer matches the shift-coordinator derivation, distinct from the provider', async () => {
    const ctx = createIdentityContext({ custody });
    expect(await ctx.coordinatorPubkey()).toBe(deriveShiftCoordinatorKey(secret).publicKey);
    expect(await ctx.coordinatorPubkey()).not.toBe(await ctx.providerPubkey());
    expect(verifyEvent((await ctx.coordinatorSigner())!.sign(template))).toBe(true);
    expect(await createIdentityContext({}).coordinatorSigner()).toBeNull();
  });

  it('degrades to null without a custody', async () => {
    for (const ctx of [createIdentityContext({}), createIdentityContext({ custody: null })]) {
      expect(await ctx.memberSigner(42)).toBeNull();
      expect(await ctx.memberPubkey(42)).toBeNull();
      expect(await ctx.providerSigner()).toBeNull();
      expect(await ctx.providerPubkey()).toBeNull();
      expect(await ctx.coordinatorPubkey()).toBeNull();
    }
  });

  it('has no signer for a missing member id', async () => {
    const ctx = createIdentityContext({ custody });
    for (const id of [undefined, null, '', ' ']) {
      expect(await ctx.memberSigner(id as never)).toBeNull();
      expect(await ctx.memberPubkey(id as never)).toBeNull();
    }
  });

  it('asks the custody once per identity and hands back the same signer', async () => {
    let calls = 0;
    const ctx = createIdentityContext({
      custody: { ...custody, deriveKey: (s) => (calls++, custody.deriveKey(s)) },
    });
    const [a, b] = await Promise.all([ctx.memberSigner(7), ctx.memberSigner('7')]);
    expect(await ctx.memberSigner(7)).toBe(a);
    expect(b.pubkey).toBe(a!.pubkey);
    await ctx.providerSigner();
    await ctx.providerPubkey();
    expect(calls).toBe(2);
  });

  it('lets a custody failure through instead of reading as "no key"', async () => {
    // Under a KMS an outage must not turn a member-signed vote or claim into
    // one the holon key signs on their behalf.
    const ctx = createIdentityContext({
      custody: { ...custody, deriveKey: async () => Promise.reject(new Error('kms unavailable')) },
    });
    await expect(ctx.memberSigner(42)).rejects.toThrow(/kms unavailable/);
    await expect(ctx.memberPubkey(42)).rejects.toThrow(/kms unavailable/);
    await expect(ctx.coordinatorSigner()).rejects.toThrow(/kms unavailable/);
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

describe('remoteSignerFromNostrConnect', () => {
  it('builds a nostrconnect URI for its client key and resolves once a signer answers', async () => {
    const userSk = generateSecretKey();
    const local = remoteSignerFromSecretKey(userSk);
    const signerPk = getPublicKey(generateSecretKey());
    let seenUri = '';
    const session = remoteSignerFromNostrConnect({
      relays: ['wss://relay.example'],
      name: 'Holons MCP',
      perms: ['sign_event:30078'],
      createClient: async (_sk, uri) => {
        seenUri = uri;
        return {
          bp: { pubkey: signerPk, relays: ['wss://relay.example'], secret: null },
          connect: async () => {},
          getPublicKey: async () => local.pubkey,
          signEvent: local.signEvent,
          nip44Encrypt: local.nip44Encrypt,
          nip44Decrypt: local.nip44Decrypt,
          close: async () => {},
        };
      },
    });
    const url = new URL(session.uri.replace('nostrconnect://', 'http://'));
    expect(url.hostname).toBe(getPublicKey(session.clientSecretKey));
    expect(url.searchParams.getAll('relay')).toEqual(['wss://relay.example']);
    expect(url.searchParams.get('secret')).toMatch(/^[0-9a-f]{32}$/);
    expect(url.searchParams.get('name')).toBe('Holons MCP');
    expect(url.searchParams.get('perms')).toBe('sign_event:30078');
    const r = await session.connected;
    expect(seenUri).toBe(session.uri);
    expect(r.pubkey).toBe(local.pubkey);
    expect(r.bunker).toEqual({ pubkey: signerPk, relays: ['wss://relay.example'], secret: null });
    const ev = await r.signEvent(template);
    expect(verifyEvent(ev)).toBe(true);
  });

  it('needs a relay', () => {
    expect(() => remoteSignerFromNostrConnect({ relays: [] })).toThrow(/relay/);
  });

  it('refuses a signature made by any key but the one the signer claims', async () => {
    const claimed = remoteSignerFromSecretKey(generateSecretKey());
    const other = remoteSignerFromSecretKey(generateSecretKey());
    const session = remoteSignerFromNostrConnect({
      relays: ['wss://relay.example'],
      createClient: async () => ({
        bp: { pubkey: claimed.pubkey, relays: ['wss://relay.example'], secret: null },
        connect: async () => {},
        getPublicKey: async () => claimed.pubkey,
        signEvent: other.signEvent,
        nip44Encrypt: other.nip44Encrypt,
        nip44Decrypt: other.nip44Decrypt,
        close: async () => {},
      }),
    });
    const r = await session.connected;
    await expect(r.signEvent(template)).rejects.toThrow(/does not verify/);
  });
});
