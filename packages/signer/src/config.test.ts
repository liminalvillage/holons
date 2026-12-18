// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { signerConfigFromEnv } from './config.js';

const BASE = {
  SIGNER_NSEC: 'a'.repeat(64),
  SIGNER_API_SECRET: 'x'.repeat(40),
  SIGNER_KEK_SECRET: 'k'.repeat(40),
  SIGNER_STORE: 'memory',
  SIGNER_RELAYS: 'wss://relay.example',
};

describe('signer config: relay tier', () => {
  it('private (default) discovers the NIP-43 relay key', () => {
    expect(signerConfigFromEnv(BASE).relayPubkey).toBeUndefined();
    expect(signerConfigFromEnv({ ...BASE, SIGNER_TENANT_RELAY: 'private' }).relayPubkey).toBeUndefined();
  });

  it('shared turns the NIP-43 removal follower off, from either env key', () => {
    expect(signerConfigFromEnv({ ...BASE, SIGNER_TENANT_RELAY: 'shared' }).relayPubkey).toBeNull();
    expect(signerConfigFromEnv({ ...BASE, HOLONS_TENANT_RELAY: 'shared' }).relayPubkey).toBeNull();
    // even a pinned relay key is ignored: there is no gateway to follow
    expect(signerConfigFromEnv({ ...BASE, HOLONS_TENANT_RELAY: 'shared', SIGNER_RELAY_PUBKEY: 'b'.repeat(64) }).relayPubkey).toBeNull();
  });

  it('rejects an unknown mode', () => {
    expect(() => signerConfigFromEnv({ ...BASE, SIGNER_TENANT_RELAY: 'hybrid' })).toThrow(/unknown relay mode/);
  });
});

describe('signer config: Holons ID', () => {
  it('releases no key and imports nothing unless told to', () => {
    const cfg = signerConfigFromEnv(BASE);
    expect(cfg.allowRelease).toBe(false);
    expect(cfg.importFrom).toBeNull();
    expect(cfg.importProviders).toBeNull();
  });

  it('SIGNER_LAZY_IMPORT=1 imports every provider; a list only those named', () => {
    const env = { ...BASE, NOSTR_DERIVATION_SECRET: 'd'.repeat(40) };
    const all = signerConfigFromEnv({ ...env, SIGNER_LAZY_IMPORT: '1' });
    expect(all.importFrom).not.toBeNull();
    expect(all.importProviders).toBeNull();
    const tg = signerConfigFromEnv({ ...env, SIGNER_LAZY_IMPORT: 'telegram' });
    expect(tg.importFrom).not.toBeNull();
    expect(tg.importProviders).toEqual(['telegram']);
    expect(signerConfigFromEnv({ ...env, SIGNER_LAZY_IMPORT: 'off' }).importFrom).toBeNull();
    expect(() => signerConfigFromEnv({ ...env, SIGNER_LAZY_IMPORT: 'telegrm' })).toThrow(/SIGNER_LAZY_IMPORT/);
    expect(() => signerConfigFromEnv({ ...BASE, SIGNER_LAZY_IMPORT: 'telegram' })).toThrow(/NOSTR_DERIVATION_SECRET/);
  });

  it('SIGNER_ALLOW_RELEASE turns key release on', () => {
    expect(signerConfigFromEnv({ ...BASE, SIGNER_ALLOW_RELEASE: '1' }).allowRelease).toBe(true);
    expect(signerConfigFromEnv({ ...BASE, SIGNER_ALLOW_RELEASE: 'no' }).allowRelease).toBe(false);
  });
});
