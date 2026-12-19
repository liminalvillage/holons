// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { didDocument, didDocumentPath, didOf, pubkeyOfDid, pubkeyOfDidDocumentFile, publicKeyMultibaseOf } from './did.js';

// The example key of the did:nostr specification.
const KEY = '124c0fa99407182ece5a24fad9b7f6674902fc422843d3128d38a0afbee0fdd2';
const DID = `did:nostr:${KEY}`;

describe('did:nostr', () => {
  it('is the hex pubkey under a prefix, and back', () => {
    expect(didOf(KEY)).toBe(DID);
    expect(didOf(KEY.toUpperCase())).toBe(DID);
    expect(pubkeyOfDid(DID)).toBe(KEY);
    expect(pubkeyOfDid(` DID:NOSTR:${KEY} `)).toBe(KEY);
  });

  it('refuses what is not a key', () => {
    expect(() => didOf('holon_abc')).toThrow();
    expect(() => didOf('235114395')).toThrow();
    expect(() => didOf('npub1zfxql2v5quvzanj6ynadndlkvays9lzz9ppaxy5d8zs2l0hqlhfq8fdyst')).toThrow();
    // 64 hex characters that are not a point on the curve
    expect(() => didOf('f'.repeat(64))).toThrow();
    expect(pubkeyOfDid('did:key:z6Mk')).toBeNull();
    expect(pubkeyOfDid(`did:nostr:${KEY.toUpperCase()}`)).toBeNull(); // the key is lowercase
    expect(pubkeyOfDid(`did:nostr:${'f'.repeat(64)}`)).toBeNull();
    expect(pubkeyOfDid(null)).toBeNull();
  });

  it('builds the minimal document of the specification', () => {
    expect(publicKeyMultibaseOf(KEY)).toBe(`fe70102${KEY}`);
    expect(didDocument(KEY)).toEqual({
      '@context': ['https://www.w3.org/ns/did/v1', 'https://www.w3.org/ns/cid/v1', 'https://w3id.org/nostr/context'],
      id: DID,
      type: 'DIDNostr',
      verificationMethod: [{ id: `${DID}#key1`, type: 'Multikey', controller: DID, publicKeyMultibase: `fe70102${KEY}` }],
      authentication: ['#key1'],
      assertionMethod: ['#key1'],
    });
  });

  it('lists relays as services, origins with a trailing slash, and nothing about the person', () => {
    const doc = didDocument(KEY, { relays: ['wss://relay.holons.io', 'wss://relay.holons.io/', 'https://not-a-relay.example', 'wss://r.example/path'] });
    expect(doc.service).toEqual([
      { id: `${DID}#relay1`, type: 'Relay', serviceEndpoint: 'wss://relay.holons.io/' },
      { id: `${DID}#relay2`, type: 'Relay', serviceEndpoint: 'wss://r.example/path' },
    ]);
    expect(Object.keys(doc)).not.toContain('alsoKnownAs');
    expect(Object.keys(doc)).not.toContain('profile');
  });

  it('names the well-known file, and reads the key back from it', () => {
    expect(didDocumentPath(KEY)).toBe(`/.well-known/did/nostr/${KEY}.json`);
    expect(pubkeyOfDidDocumentFile(`${KEY}.json`)).toBe(KEY);
    expect(pubkeyOfDidDocumentFile(`${KEY.toUpperCase()}.json`)).toBeNull();
    expect(pubkeyOfDidDocumentFile(`${KEY}`)).toBeNull();
    expect(pubkeyOfDidDocumentFile(`../${KEY}.json`)).toBeNull();
  });
});
