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
