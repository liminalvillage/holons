// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The gate for the key-custody unification (docs/plans/key-custody-unification.md):
// the custody path must give byte-for-byte the keys the secret-taking
// functions in derive.ts give today — member, identity provider and shift
// coordinator — including the counter retry. If one of these fails, moving a
// surface onto the custody layer would rotate real identities.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import {
  createAwsKmsCustody,
  createSecretCustody,
  custodyFromEnv,
  custodialDerivationMessage,
  withRotation,
  SERVICE_KEY_NAMES,
  type KeySubject,
} from './custody.js';
import { createCustodyKeys } from './custody-keys.js';
import { deriveIdentityProviderKey, deriveShiftCoordinatorKey, deriveTelegramNostrKey } from './derive.js';

// Messages whose MAC is forced out of range (0xff…ff ≥ the curve order), so
// both paths have to take the `:1` counter retry. A real out-of-range MAC has
// probability ~2^-128; forcing it is the only way to exercise the retry.
const forced = vi.hoisted(() => new Set<string>());

vi.mock('@noble/hashes/hmac', async (importOriginal) => {
  const real = await importOriginal<typeof import('@noble/hashes/hmac')>();
  const dec = new TextDecoder();
  const wrapped = ((hash: unknown, key: Uint8Array, message: Uint8Array) =>
    forced.has(dec.decode(message))
      ? new Uint8Array(32).fill(0xff)
      : (real.hmac as (h: unknown, k: Uint8Array, m: Uint8Array) => Uint8Array)(hash, key, message)) as typeof real.hmac;
  wrapped.create = real.hmac.create;
  return { ...real, hmac: wrapped };
});

afterEach(() => forced.clear());

const SECRET = 'derivation-secret-for-tests';
const enc = new TextEncoder();
const macHex = (secret: string, message: string) => bytesToHex(hmac(sha256, enc.encode(secret), enc.encode(message)));

describe('custody path = secret-taking derivation (no pubkey changes)', () => {
  const secrets = [SECRET, 'another-secret-of-enough-length', 'ünïcödé-secret-with-multibyte-chars'];
  const ids: (string | number)[] = [235114395, '235114395', 1, '-1001234567890', 9007199254740991];

  it('member keys match deriveTelegramNostrKey', async () => {
    for (const secret of secrets) {
      const keys = createCustodyKeys(createSecretCustody({ secret }));
      for (const id of ids) {
        expect(await keys.memberKey(id)).toEqual(deriveTelegramNostrKey(id, secret));
        expect(await keys.memberPubkey(id)).toBe(deriveTelegramNostrKey(id, secret).publicKey);
      }
    }
  });

  it('service keys match deriveIdentityProviderKey / deriveShiftCoordinatorKey', async () => {
    for (const secret of secrets) {
      const keys = createCustodyKeys(createSecretCustody({ secret }));
      expect(await keys.serviceKey('identity-provider')).toEqual(deriveIdentityProviderKey(secret));
      expect(await keys.serviceKey('shift-coordinator')).toEqual(deriveShiftCoordinatorKey(secret));
    }
  });

  it('holds through custodyFromEnv, the one reader of the secret', async () => {
    const keys = createCustodyKeys(custodyFromEnv({ NOSTR_DERIVATION_SECRET: SECRET })!);
    expect(await keys.memberKey(42)).toEqual(deriveTelegramNostrKey(42, SECRET));
    expect(await keys.serviceKey('identity-provider')).toEqual(deriveIdentityProviderKey(SECRET));
    expect(await keys.serviceKey('shift-coordinator')).toEqual(deriveShiftCoordinatorKey(SECRET));
  });

  // Vectors computed with deriveTelegramNostrKey / deriveIdentityProviderKey /
  // deriveShiftCoordinatorKey, so they still guard the keys once those are gone.
  it('pins the keys for the test secret', async () => {
    const keys = createCustodyKeys(createSecretCustody({ secret: SECRET }));
    expect(await keys.memberPubkey(235114395)).toBe('9d4e9e4418be76918f7184c6a2f12a8ee35a930aec9f9df787f7f72c55c5c12b');
    expect((await keys.serviceKey('identity-provider')).publicKey).toBe('c0b7c18b81a4334c8e971aef25e5f8c342faa19eedc21f5356215f5bd3888881');
    expect((await keys.serviceKey('shift-coordinator')).publicKey).toBe('54f038c025ab8072b2aac9388e02068177b55f81d0e033ee5ac656b89b9df170');
  });
});

describe('counter retry on an out-of-range scalar', () => {
  it('a member key takes the same `:1` retry on both paths', async () => {
    forced.add('telegram:777');
    const viaCustody = await createCustodyKeys(createSecretCustody({ secret: SECRET })).memberKey(777);
    expect(viaCustody).toEqual(deriveTelegramNostrKey(777, SECRET));
    // …and the retry really ran: the key is the MAC of the suffixed message.
    expect(viaCustody.privateKey).toBe(macHex(SECRET, 'telegram:777:1'));
  });

  it('retries past several bad counters', async () => {
    for (const m of ['telegram:778', 'telegram:778:1', 'telegram:778:2']) forced.add(m);
    const viaCustody = await createCustodyKeys(createSecretCustody({ secret: SECRET })).memberKey('778');
    expect(viaCustody).toEqual(deriveTelegramNostrKey('778', SECRET));
    expect(viaCustody.privateKey).toBe(macHex(SECRET, 'telegram:778:3'));
  });

  it('service keys take the same retry on both paths', async () => {
    forced.add('holons-identity-v1:service:identity-provider');
    forced.add('holons-identity-v1:service:shift-coordinator');
    const keys = createCustodyKeys(createSecretCustody({ secret: SECRET }));
    const provider = await keys.serviceKey('identity-provider');
    const coordinator = await keys.serviceKey('shift-coordinator');
    expect(provider).toEqual(deriveIdentityProviderKey(SECRET));
    expect(coordinator).toEqual(deriveShiftCoordinatorKey(SECRET));
    expect(provider.privateKey).toBe(macHex(SECRET, 'holons-identity-v1:service:identity-provider:1'));
    expect(coordinator.privateKey).toBe(macHex(SECRET, 'holons-identity-v1:service:shift-coordinator:1'));
  });
});

describe('deriveKeySync (a custody key held in this process)', () => {
  const subjects: KeySubject[] = [
    { provider: 'telegram', subject: '235114395' },
    { provider: 'email', subject: 'a@b.co' },
    { provider: 'service', subject: 'identity-provider' },
    { provider: 'service', subject: 'shift-coordinator' },
  ];

  it('gives the same key as deriveKey, also through rotation and custodyFromEnv', async () => {
    const plain = createSecretCustody({ secret: SECRET });
    const rotating = withRotation(plain, [createSecretCustody({ secret: 'older-secret', keyId: 'env:v0' })]);
    const fromEnv = custodyFromEnv({ NOSTR_DERIVATION_SECRET: SECRET })!;
    for (const custody of [plain, rotating, fromEnv]) {
      for (const s of subjects) expect(custody.deriveKeySync!(s)).toEqual(await custody.deriveKey(s));
    }
    expect(plain.deriveKeySync!(subjects[0])).toEqual(deriveTelegramNostrKey('235114395', SECRET));
  });

  it('takes the same counter retry', () => {
    forced.add('telegram:779');
    const key = createSecretCustody({ secret: SECRET }).deriveKeySync!({ provider: 'telegram', subject: '779' });
    expect(key).toEqual(deriveTelegramNostrKey(779, SECRET));
    expect(key.privateKey).toBe(macHex(SECRET, 'telegram:779:1'));
  });

  it('does not exist on a KMS custody, where every key is a network call', () => {
    const kms = createAwsKmsCustody({ keyId: 'k', client: { generateMac: async () => ({ Mac: new Uint8Array(32) }) } });
    expect(kms.deriveKeySync).toBeUndefined();
    expect(withRotation(kms).deriveKeySync).toBeUndefined();
  });
});

describe('service subjects', () => {
  it('have FROZEN messages under the identity prefix', () => {
    expect(custodialDerivationMessage({ provider: 'service', subject: 'identity-provider' })).toBe(
      'holons-identity-v1:service:identity-provider',
    );
    expect(custodialDerivationMessage({ provider: 'service', subject: 'shift-coordinator' })).toBe(
      'holons-identity-v1:service:shift-coordinator',
    );
    expect([...SERVICE_KEY_NAMES].sort()).toEqual(['billing', 'identity-provider', 'shift-coordinator']);
  });

  it('accept only the named service keys', () => {
    for (const subject of ['', 'admin', 'identity-provider:1', '__proto__', 'constructor']) {
      expect(() => custodialDerivationMessage({ provider: 'service', subject } as never)).toThrow();
    }
  });

  it('cannot be reached by a login subject that spells one out', async () => {
    const custody = createSecretCustody({ secret: SECRET });
    const service = new Set<string>();
    for (const name of SERVICE_KEY_NAMES) service.add((await custody.deriveKey({ provider: 'service', subject: name })).publicKey);
    for (const provider of ['telegram', 'email', 'oidc'] as const) {
      for (const subject of ['service:identity-provider', 'identity-provider', 'holons-identity-v1:service:shift-coordinator']) {
        expect(service.has((await custody.deriveKey({ provider, subject })).publicKey)).toBe(false);
      }
    }
  });
});

describe('createCustodyKeys', () => {
  const counting = () => {
    const inner = createSecretCustody({ secret: SECRET });
    const calls: string[] = [];
    return {
      calls,
      custody: {
        ...inner,
        deriveKey: (s: Parameters<typeof inner.deriveKey>[0]) => {
          calls.push(custodialDerivationMessage(s));
          return inner.deriveKey(s);
        },
      },
    };
  };

  it('asks the custody once per subject, also for concurrent callers', async () => {
    const { custody, calls } = counting();
    const keys = createCustodyKeys(custody);
    const [a, b, pub] = await Promise.all([keys.memberKey(5), keys.memberKey('5'), keys.memberPubkey(5)]);
    expect(a).toEqual(b);
    expect(pub).toBe(a.publicKey);
    await keys.serviceKey('shift-coordinator');
    await keys.serviceKey('shift-coordinator');
    expect(calls).toEqual(['telegram:5', 'holons-identity-v1:service:shift-coordinator']);
  });

  it('does not remember a failure (a KMS outage must not stick)', async () => {
    const inner = createSecretCustody({ secret: SECRET });
    let down = true;
    const keys = createCustodyKeys({
      ...inner,
      deriveKey: async (s) => {
        if (down) throw new Error('kms unavailable');
        return inner.deriveKey(s);
      },
    });
    await expect(keys.memberKey(9)).rejects.toThrow(/kms unavailable/);
    down = false;
    expect(await keys.memberKey(9)).toEqual(deriveTelegramNostrKey(9, SECRET));
  });

  it('keeps at most `max` keys, dropping the least recently used', async () => {
    const { custody, calls } = counting();
    const keys = createCustodyKeys(custody, { max: 2 });
    await keys.memberKey(1);
    await keys.memberKey(2);
    await keys.memberKey(1); // 1 is now the most recent
    await keys.memberKey(3); // evicts 2
    await keys.memberKey(1);
    await keys.memberKey(2);
    expect(calls).toEqual(['telegram:1', 'telegram:2', 'telegram:3', 'telegram:2']);
  });

  it('rejects a missing member id instead of deriving "telegram:undefined"', async () => {
    const keys = createCustodyKeys(createSecretCustody({ secret: SECRET }));
    for (const id of [undefined, null, '', '  ']) {
      await expect(keys.memberKey(id as never)).rejects.toThrow(/telegram id/);
    }
  });
});
