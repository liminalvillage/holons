// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { createSecretCustody, withRotation } from '@holons/core/auth';
import { openSecret, rewrap, sealSecret } from './envelope.js';

const secret = new Uint8Array(32).map((_, i) => i + 1);

describe('envelope encryption', () => {
  const kek = withRotation(createSecretCustody({ secret: 'kek-v1', keyId: 'kek:v1' }));

  it('round-trips and never stores the secret in clear', async () => {
    const sealed = await sealSecret(kek, 'email:a@b.co', secret);
    expect(sealed).toMatchObject({ v: 1, alg: 'A256GCM', kek: 'kek:v1' });
    expect(JSON.stringify(sealed)).not.toContain(Buffer.from(secret).toString('base64'));
    expect(await openSecret(kek, 'email:a@b.co', sealed)).toEqual(secret);
    // A fresh data key per seal.
    expect((await sealSecret(kek, 'email:a@b.co', secret)).dek).not.toBe(sealed.dek);
  });

  it('binds the ciphertext to its row and its KEK', async () => {
    const sealed = await sealSecret(kek, 'email:a@b.co', secret);
    await expect(openSecret(kek, 'email:x@b.co', sealed)).rejects.toThrow();
    const other = withRotation(createSecretCustody({ secret: 'other', keyId: 'kek:v1' }));
    await expect(openSecret(other, 'email:a@b.co', sealed)).rejects.toThrow();
    await expect(openSecret(withRotation(createSecretCustody({ secret: 'x', keyId: 'kek:v9' })), 'email:a@b.co', sealed)).rejects.toThrow(/kek:v1/);
  });

  it('re-wraps under a rotated KEK without touching the secret', async () => {
    const sealed = await sealSecret(kek, 'telegram:42', secret);
    const rotated = withRotation(createSecretCustody({ secret: 'kek-v2', keyId: 'kek:v2' }), [createSecretCustody({ secret: 'kek-v1', keyId: 'kek:v1' })]);
    expect(await openSecret(rotated, 'telegram:42', sealed)).toEqual(secret);
    const re = (await rewrap(rotated, 'telegram:42', sealed))!;
    expect(re.kek).toBe('kek:v2');
    expect(re.ct).toBe(sealed.ct);
    expect(await openSecret(withRotation(createSecretCustody({ secret: 'kek-v2', keyId: 'kek:v2' })), 'telegram:42', re)).toEqual(secret);
    expect(await rewrap(rotated, 'telegram:42', re)).toBeNull();
  });
});
