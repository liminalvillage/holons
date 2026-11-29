// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import {
  custodialDerivationMessage,
  createSecretCustody,
  createMacCustody,
  createAwsKmsCustody,
  createGcpKmsCustody,
  withRotation,
  planKeyRotation,
  custodyFromEnv,
  type AwsKmsMacClient,
  type GcpKmsMacClient,
} from './custody.js';

const SECRET = 'derivation-secret-for-tests';
const enc = new TextEncoder();

describe('custodialDerivationMessage (FROZEN)', () => {
  it('keeps the legacy unprefixed Telegram spelling', () => {
    expect(custodialDerivationMessage({ provider: 'telegram', subject: '42' })).toBe('telegram:42');
  });
  it('namespaces new providers under the identity prefix', () => {
    expect(custodialDerivationMessage({ provider: 'email', subject: 'a@b.co' })).toBe(
      'holons-identity-v1:email:a@b.co',
    );
    expect(custodialDerivationMessage({ provider: 'oidc', subject: 'https://i|s' })).toBe(
      'holons-identity-v1:oidc:https://i|s',
    );
  });
  it('rejects an empty subject', () => {
    expect(() => custodialDerivationMessage({ provider: 'email', subject: '' })).toThrow();
  });
});

describe('createSecretCustody', () => {
  it('reproduces the pre-custody Telegram derivation byte for byte', async () => {
    // Vector computed with the deleted apps/web deriveNostrKey (HMAC(secret, "telegram:<id>")).
    const k = await createSecretCustody({ secret: SECRET }).deriveKey({ provider: 'telegram', subject: '235114395' });
    expect(k.privateKey).toBe('9538c68231a9d055059f656337687ed73d4dc08fb4d63fce2771d477597a06a4');
    expect(k.publicKey).toBe('9d4e9e4418be76918f7184c6a2f12a8ee35a930aec9f9df787f7f72c55c5c12b');
  });

  it('separates providers for the same subject string', async () => {
    const c = createSecretCustody({ secret: SECRET });
    const a = await c.deriveKey({ provider: 'email', subject: 'x@y.co' });
    const b = await c.deriveKey({ provider: 'oidc', subject: 'x@y.co' });
    expect(a.publicKey).not.toBe(b.publicKey);
  });

  it('trims the secret and refuses an empty one', async () => {
    const a = await createSecretCustody({ secret: ` ${SECRET}\n` }).deriveKey({ provider: 'telegram', subject: '1' });
    const b = await createSecretCustody({ secret: SECRET }).deriveKey({ provider: 'telegram', subject: '1' });
    expect(a).toEqual(b);
    expect(() => createSecretCustody({ secret: '  ' })).toThrow(/NOSTR_DERIVATION_SECRET/);
  });
});

describe('KMS adapters', () => {
  // A fake KMS whose HMAC key is the env secret = "imported key material".
  const fakeMac = (m: Uint8Array) => hmac(sha256, enc.encode(SECRET), m);

  it('aws-kms with imported key material keeps identities', async () => {
    const calls: unknown[] = [];
    const client: AwsKmsMacClient = {
      async generateMac(input) {
        calls.push(input.KeyId);
        expect(input.MacAlgorithm).toBe('HMAC_SHA_256');
        return { Mac: fakeMac(input.Message) };
      },
    };
    const kms = createAwsKmsCustody({ keyId: 'arn:aws:kms:eu:1:key/x', client });
    const env = createSecretCustody({ secret: SECRET });
    const s = { provider: 'email' as const, subject: 'a@b.co' };
    expect(await kms.deriveKey(s)).toEqual(await env.deriveKey(s));
    expect(kms.kind).toBe('aws-kms');
    expect(calls[0]).toBe('arn:aws:kms:eu:1:key/x');
  });

  it('gcp-kms calls MacSign on the key version', async () => {
    const client: GcpKmsMacClient = {
      async macSign(req) {
        expect(req.name).toBe('projects/p/locations/eu/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1');
        return { mac: fakeMac(req.data) };
      },
    };
    const kms = createGcpKmsCustody({
      keyVersionName: 'projects/p/locations/eu/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1',
      client,
    });
    const k = await kms.deriveKey({ provider: 'telegram', subject: '235114395' });
    expect(k.publicKey).toBe('9d4e9e4418be76918f7184c6a2f12a8ee35a930aec9f9df787f7f72c55c5c12b');
  });

  it('rejects a MAC oracle that returns the wrong length', async () => {
    const bad = createMacCustody({ kind: 'x', keyId: 'x', mac: () => new Uint8Array(16) });
    await expect(bad.deriveKey({ provider: 'email', subject: 'a@b.co' })).rejects.toThrow(/32 bytes/);
  });
});

describe('rotation', () => {
  it('plans old → new pubkeys per subject, public keys only', async () => {
    const oldC = createSecretCustody({ secret: 'old-secret', keyId: 'env:v1' });
    const newC = createSecretCustody({ secret: 'new-secret', keyId: 'env:v2' });
    const s = { provider: 'oidc' as const, subject: 'https://accounts.google.com|123' };
    const plan = await planKeyRotation(withRotation(newC, [oldC]), s);
    expect(plan.current).toEqual({ keyId: 'env:v2', publicKey: (await newC.deriveKey(s)).publicKey });
    expect(plan.previous).toEqual([{ keyId: 'env:v1', publicKey: (await oldC.deriveKey(s)).publicKey }]);
    expect(JSON.stringify(plan)).not.toMatch((await newC.deriveKey(s)).privateKey);
  });

  it('has nothing to migrate without previous generations', async () => {
    const plan = await planKeyRotation(createSecretCustody({ secret: SECRET }), { provider: 'email', subject: 'a@b.co' });
    expect(plan.previous).toEqual([]);
  });
});

describe('custodyFromEnv', () => {
  it('is null when nothing is configured', () => {
    expect(custodyFromEnv({})).toBeNull();
    // Signer custody derives nothing here, even with a secret present.
    expect(custodyFromEnv({ KEY_CUSTODY: 'signer', NOSTR_DERIVATION_SECRET: SECRET })).toBeNull();
  });

  it('defaults to the env secret adapter', async () => {
    const c = custodyFromEnv({ NOSTR_DERIVATION_SECRET: SECRET })!;
    expect(c.kind).toBe('env-secret');
    expect(c.keyId).toBe('env:v1');
    expect((await c.deriveKey({ provider: 'telegram', subject: '235114395' })).publicKey).toBe(
      '9d4e9e4418be76918f7184c6a2f12a8ee35a930aec9f9df787f7f72c55c5c12b',
    );
  });

  it('wires previous secrets for rotation', () => {
    const c = custodyFromEnv({
      NOSTR_DERIVATION_SECRET: 'new',
      NOSTR_DERIVATION_KEY_ID: 'env:v2', // retired: no longer read
      NOSTR_DERIVATION_SECRET_PREVIOUS: 'old1, old2',
    })!;
    expect(c.keyId).toBe('env:v1');
    expect(c.previous.map((p) => p.keyId)).toEqual(['env:previous-1', 'env:previous-2']);
  });

  it('fails loud for a KMS adapter without a key id or client', () => {
    expect(() => custodyFromEnv({ KEY_CUSTODY: 'aws-kms' })).toThrow(/KEY_CUSTODY_KMS_KEY_ID/);
    expect(() => custodyFromEnv({ KEY_CUSTODY: 'aws-kms', KEY_CUSTODY_KMS_KEY_ID: 'k' })).toThrow(/client/);
    expect(() => custodyFromEnv({ KEY_CUSTODY: 'gcp-kms', KEY_CUSTODY_KMS_KEY_ID: 'k' })).toThrow(/client/);
    expect(() => custodyFromEnv({ KEY_CUSTODY: 'vault' })).toThrow(/unknown/);
  });

  it('uses an injected KMS client', () => {
    const c = custodyFromEnv(
      { KEY_CUSTODY: 'aws-kms', KEY_CUSTODY_KMS_KEY_ID: 'k' },
      { aws: { generateMac: async () => ({ Mac: new Uint8Array(32) }) } },
    )!;
    expect(c.kind).toBe('aws-kms');
  });
});
