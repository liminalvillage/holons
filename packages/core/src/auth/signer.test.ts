// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { v2 as nip44 } from 'nostr-tools/nip44';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import {
  bunkerUrl,
  keyRotationTemplate,
  parseBunkerUrl,
  parseSignerSubjectId,
  signControlRequest,
  signerKindsFor,
  signerSubjectId,
  verifyControlRequest,
  verifyKeyRotationProof,
  SIGNER_DEFAULT_KINDS,
  isAccountSubjectId,
  isSignerSubjectId,
  newAccountSubjectId,
  openAdoptedKey,
  openReleasedKey,
  sealAdoptedKey,
  sealReleasedKey,
} from './signer.js';
import { createSecretCustody, signerCustodyFromEnv, withRotation, KEK_DERIVATION_PREFIX } from './custody.js';

const SECRET = 'x'.repeat(40);

describe('signer subject ids', () => {
  it('round-trips the session sub spelling', () => {
    expect(signerSubjectId({ provider: 'email', subject: 'a@b.co' })).toBe('email:a@b.co');
    expect(parseSignerSubjectId('oidc:https://i|s')).toEqual({ provider: 'oidc', subject: 'https://i|s' });
    expect(parseSignerSubjectId('telegram:42')).toEqual({ provider: 'telegram', subject: '42' });
    expect(parseSignerSubjectId('nostr:abc')).toBeNull();
  });
});

describe('kind policy', () => {
  it('lets members sign what Holons writes and narrows viewers', () => {
    for (const k of [30078, 1808, 13, 22242, 24133, 0, 31923, 31925, 30402, 30003, 9021, 5, 28934, 28936]) {
      expect(SIGNER_DEFAULT_KINDS).toContain(k);
    }
    expect(signerKindsFor('member')).toBe(SIGNER_DEFAULT_KINDS);
    expect(signerKindsFor('viewer')).not.toContain(1808);
    expect(signerKindsFor('nonsense')).toBe(SIGNER_DEFAULT_KINDS);
    expect(signerKindsFor('viewer', { viewer: [22242] })).toEqual([22242]);
  });
});

describe('control channel', () => {
  const req = { secret: SECRET, method: 'POST', path: '/v1/authorize', body: '{"a":1}' };
  it('accepts a fresh signed request once', () => {
    const header = signControlRequest({ ...req, now: 1000, nonce: 'a'.repeat(32) });
    const seen = new Set<string>();
    const once = (n: string) => (seen.has(n) ? true : (seen.add(n), false));
    expect(verifyControlRequest({ ...req, header, now: 1010, seen: once })).toEqual({ ok: true, nonce: 'a'.repeat(32) });
    expect(verifyControlRequest({ ...req, header, now: 1010, seen: once })).toMatchObject({ ok: false, reason: 'replayed request' });
  });
  it('refuses tampering, staleness and a wrong secret', () => {
    const header = signControlRequest({ ...req, now: 1000 });
    expect(verifyControlRequest({ ...req, body: '{"a":2}', header, now: 1000 }).ok).toBe(false);
    expect(verifyControlRequest({ ...req, path: '/v1/revoke', header, now: 1000 }).ok).toBe(false);
    expect(verifyControlRequest({ ...req, header, now: 2000 })).toMatchObject({ reason: 'stale request' });
    expect(verifyControlRequest({ ...req, secret: 'y'.repeat(40), header, now: 1000 }).ok).toBe(false);
    expect(verifyControlRequest({ ...req, header: 'Bearer x', now: 1000 }).ok).toBe(false);
  });
  it('refuses a short secret', () => {
    expect(() => signControlRequest({ ...req, secret: 'short' })).toThrow(/32/);
  });
});

describe('bunker URL', () => {
  it('round-trips relays and the secret', () => {
    const pubkey = getPublicKey(generateSecretKey());
    const url = bunkerUrl({ pubkey, relays: ['wss://r.example', 'ws://127.0.0.1:7'], secret: 's3cret' });
    expect(url.startsWith(`bunker://${pubkey}?`)).toBe(true);
    expect(parseBunkerUrl(url)).toEqual({ pubkey, relays: ['wss://r.example', 'ws://127.0.0.1:7'], secret: 's3cret' });
    expect(parseBunkerUrl(`bunker://${pubkey}`)).toBeNull();
    expect(() => bunkerUrl({ pubkey: 'nope', relays: [], secret: null })).toThrow();
  });
});

describe('key rotation proof', () => {
  it('verifies the old key naming its successor', () => {
    const oldSk = generateSecretKey();
    const next = getPublicKey(generateSecretKey());
    const proof = finalizeEvent(keyRotationTemplate({ newPubkey: next, now: 100 }), oldSk);
    expect(verifyKeyRotationProof(proof)).toEqual({ from: getPublicKey(oldSk), to: next, at: 100 });
    expect(verifyKeyRotationProof({ ...proof, content: 'x' })).toBeNull();
    const forged = { ...proof, tags: [['t', 'holons-key-rotation'], ['p', getPublicKey(generateSecretKey()), '', 'successor']] };
    expect(verifyKeyRotationProof(forged)).toBeNull();
  });
});

describe('wrapping keys (signer KEK)', () => {
  it('is deterministic per context, domain-separated from user keys', async () => {
    const c = createSecretCustody({ secret: 'kek-secret' });
    const a = await c.wrappingKey('row-1');
    expect(a).toHaveLength(32);
    expect(await c.wrappingKey('row-1')).toEqual(a);
    expect(await c.wrappingKey('row-2')).not.toEqual(a);
    const user = await c.deriveKey({ provider: 'email', subject: 'row-1' });
    expect(Buffer.from(a).toString('hex')).not.toBe(user.privateKey);
    expect(KEK_DERIVATION_PREFIX).toBe('holons-signer-kek-v1');
    expect(await withRotation(c).wrappingKey('row-1')).toEqual(a);
  });
  it('reads the signer custody from its own keys only', async () => {
    expect(signerCustodyFromEnv({ NOSTR_DERIVATION_SECRET: 'not-mine' })).toBeNull();
    const c = signerCustodyFromEnv({ SIGNER_KEK_SECRET: 'kek', SIGNER_KEK_SECRET_PREVIOUS: 'old' })!;
    expect(c.kind).toBe('env-secret');
    expect(c.keyId).toBe('signer-env:v1');
    expect(c.previous.map((p) => p.keyId)).toEqual(['signer-env:previous-1']);
    expect(() => signerCustodyFromEnv({ SIGNER_KEY_CUSTODY: 'aws-kms' })).toThrow(/SIGNER_KMS_KEY_ID/);
    expect(() => signerCustodyFromEnv({ SIGNER_KEY_CUSTODY: 'aws-kms', SIGNER_KMS_KEY_ID: 'k' })).toThrow(/SIGNER_KEY_CUSTODY=aws-kms/);
  });
});

describe('Holons ID: accounts and the key in transit', () => {
  it('account ids are random, and a signer subject is an account or a sign-in', () => {
    const a = newAccountSubjectId();
    expect(a).toMatch(/^account:[0-9a-f]{32}$/);
    expect(newAccountSubjectId()).not.toBe(a);
    expect(isAccountSubjectId(a)).toBe(true);
    expect(isAccountSubjectId('account:xyz')).toBe(false);
    expect(isAccountSubjectId('email:a@b.co')).toBe(false);
    expect(isSignerSubjectId(a)).toBe(true);
    expect(isSignerSubjectId('email:a@b.co')).toBe(true);
    expect(isSignerSubjectId('nostr:abc')).toBe(false);
  });

  it('a released key opens only on the device it was sealed to', () => {
    const account = generateSecretKey();
    const device = generateSecretKey();
    const other = generateSecretKey();
    const pubkey = getPublicKey(account);
    const sealed = sealReleasedKey(account, getPublicKey(device));
    expect(sealed).not.toContain(Buffer.from(account).toString('hex'));
    expect(openReleasedKey({ sealed, pubkey, clientSecretKey: device })).toBe(Buffer.from(account).toString('hex'));
    expect(openReleasedKey({ sealed, pubkey, clientSecretKey: other })).toBeNull();
    // Claimed to be another account's key: refused, whatever it decrypts to.
    expect(openReleasedKey({ sealed, pubkey: getPublicKey(other), clientSecretKey: device })).toBeNull();
    expect(openReleasedKey({ sealed: 'junk', pubkey, clientSecretKey: device })).toBeNull();
  });

  it('a key brought to the vault opens only there, and only as the key it says it is', () => {
    const mine = generateSecretKey();
    const vault = generateSecretKey();
    const adopted = sealAdoptedKey(mine, getPublicKey(vault));
    expect(adopted.pubkey).toBe(getPublicKey(mine));
    expect(openAdoptedKey(adopted, vault)).toBe(Buffer.from(mine).toString('hex'));
    expect(openAdoptedKey(adopted, generateSecretKey())).toBeNull();
    expect(openAdoptedKey({ ...adopted, pubkey: getPublicKey(generateSecretKey()) }, vault)).toBeNull();
  });

  it('the key itself cannot open what carries it, with either end as the peer', () => {
    // What an app holding only a signer connection could ask the signer to
    // do: nip44_decrypt as the account, with the other end as the peer.
    const account = generateSecretKey();
    const device = generateSecretKey();
    const vault = generateSecretKey();
    const asAccount = (peer: Uint8Array, blob: string) => {
      const body = blob.slice(blob.indexOf('.') + 1);
      try {
        return nip44.decrypt(body, nip44.utils.getConversationKey(account, getPublicKey(peer)));
      } catch {
        return null;
      }
    };
    const released = sealReleasedKey(account, getPublicKey(device));
    expect(asAccount(device, released)).toBeNull();
    expect(asAccount(device, released.slice(0, 64))).toBeNull();
    const adopted = sealAdoptedKey(account, getPublicKey(vault));
    expect(asAccount(vault, adopted.sealed)).toBeNull();
    // Each message has its own sender: the same key sealed twice differs.
    expect(sealReleasedKey(account, getPublicKey(device)).slice(0, 64)).not.toBe(released.slice(0, 64));
  });

  it('a release and an adoption never open as each other', () => {
    const account = generateSecretKey();
    const peer = generateSecretKey();
    const pubkey = getPublicKey(account);
    // The same two keys, the other direction and purpose.
    const released = sealReleasedKey(account, getPublicKey(peer));
    expect(openAdoptedKey({ pubkey, sealed: released }, peer)).toBeNull();
    const adopted = sealAdoptedKey(account, getPublicKey(peer));
    expect(openReleasedKey({ sealed: adopted.sealed, pubkey, clientSecretKey: peer })).toBeNull();
  });
});
