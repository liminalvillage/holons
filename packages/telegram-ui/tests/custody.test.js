// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The bot's one custody module: the keys it hands out are the keys the
// derivation secret always gave, and the custody modes it cannot serve are
// refused instead of quietly falling back to the secret.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  deriveIdentityProviderKey,
  deriveTelegramNostrKey,
} from '@holons/core/auth';
import { createIdentityContext } from '@holons/core/holosphere';
import { botKeys } from '../src/custody.js';

const SECRET = 'bot-derivation-secret-for-tests';
const KEYS = [
  'KEY_CUSTODY',
  'NOSTR_DERIVATION_SECRET',
  'NOSTR_DERIVATION_SECRET_PREVIOUS',
  'KEY_CUSTODY_KMS_KEY_ID',
];
const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
const setEnv = env => {
  for (const k of KEYS) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
};

afterEach(() => {
  setEnv(saved);
  vi.restoreAllMocks();
});

describe('botKeys', () => {
  it('gives the keys the derivation secret always gave', () => {
    const keys = botKeys(SECRET);
    expect(keys.memberKey(235114395)).toEqual(
      deriveTelegramNostrKey(235114395, SECRET)
    );
    expect(keys.memberPubkey('235114395')).toBe(
      deriveTelegramNostrKey('235114395', SECRET).publicKey
    );
    expect(keys.providerKey()).toEqual(deriveIdentityProviderKey(SECRET));
  });

  it('trims the secret, as every other surface does', () => {
    expect(botKeys(` ${SECRET}\n`).memberPubkey(1)).toBe(
      botKeys(SECRET).memberPubkey(1)
    );
  });

  it('signs through the identity context with the same member key', async () => {
    const keys = botKeys(SECRET);
    const identity = createIdentityContext({ custody: keys.custody });
    expect(await identity.memberPubkey(42)).toBe(keys.memberPubkey(42));
  });

  it('has no key for a missing id, and no keys without a secret', () => {
    const keys = botKeys(SECRET);
    for (const id of [undefined, null, '', ' ']) {
      expect(keys.memberKey(id)).toBeNull();
      expect(keys.memberPubkey(id)).toBeNull();
    }
    expect(botKeys('')).toBeNull();
    expect(botKeys('   ')).toBeNull();
  });

  it('derives nothing from a person who is their own key', () => {
    // A key is not a Telegram id: deriving from it signs as nobody.
    const keys = botKeys(SECRET);
    for (const id of ['ab'.repeat(32), 'AB'.repeat(32)]) {
      expect(keys.memberKey(id)).toBeNull();
      expect(keys.memberPubkey(id)).toBeNull();
    }
  });

  it('reads the process env, and follows it when it changes', () => {
    setEnv({ NOSTR_DERIVATION_SECRET: SECRET });
    const first = botKeys();
    expect(first.memberPubkey(7)).toBe(
      deriveTelegramNostrKey(7, SECRET).publicKey
    );
    expect(botKeys()).toBe(first); // built once
    setEnv({ NOSTR_DERIVATION_SECRET: 'another-secret-for-the-bot' });
    expect(botKeys().memberPubkey(7)).toBe(
      deriveTelegramNostrKey(7, 'another-secret-for-the-bot').publicKey
    );
    setEnv({});
    expect(botKeys()).toBeNull();
  });

  it('refuses KEY_CUSTODY=signer loudly instead of deriving from the secret', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    setEnv({ KEY_CUSTODY: 'signer', NOSTR_DERIVATION_SECRET: SECRET });
    expect(botKeys()).toBeNull();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0][0]).toMatch(
      /KEY_CUSTODY=signer is not supported on the bot.*member signing is OFF/
    );
    // Asked again, it stays off and does not repeat itself.
    expect(botKeys()).toBeNull();
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('refuses a KMS custody loudly: the projection signer cannot wait for one', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    setEnv({
      KEY_CUSTODY: 'aws-kms',
      KEY_CUSTODY_KMS_KEY_ID: 'arn:aws:kms:eu:1:key/x',
      NOSTR_DERIVATION_SECRET: SECRET,
    });
    expect(botKeys()).toBeNull();
    expect(logged.mock.calls[0][0]).toMatch(/aws-kms.*member signing is OFF/);
  });
});
