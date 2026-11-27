// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * NIP-43 relay access, the pure half (relay-access.js): relay-minted claims,
 * targeted claims and their proofs, the request templates, NIP-11 checks.
 */
import { generateSecretKey, getPublicKey } from '../nostr-events.js';
import {
  NIP43_JOIN_KIND, NIP43_LEAVE_KIND,
  mintClaim, readClaim, verifyClaim, signClaimProof, verifyClaimProof,
  joinRequestTemplate, leaveRequestTemplate, relayInfoUrl, supportsNip43, isProtected, tagValue,
} from '../relay-access.js';

const key = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };

describe('relay-access: claims', () => {
  const relay = key();
  const now = 1_800_000_000;

  test('a minted claim verifies against the relay key until it expires', () => {
    const claim = mintClaim({ relaySecretKey: relay.sk, ttlSec: 60, now });
    expect(readClaim(claim)).toMatchObject({ exp: now + 60, to: null });
    expect(verifyClaim(claim, relay.pk, now)).toMatchObject({ ok: true });
    expect(verifyClaim(claim, relay.pk, now + 60)).toEqual({ ok: false, reason: 'expired' });
    expect(verifyClaim(claim, key().pk, now)).toEqual({ ok: false, reason: 'invalid' });
  });

  test('a tampered or malformed claim is invalid', () => {
    const claim = mintClaim({ relaySecretKey: relay.sk, ttlSec: 60, now });
    const parts = claim.split('.');
    const longer = [...parts.slice(0, 3), String(now + 99999), ...parts.slice(4)].join('.');
    expect(verifyClaim(longer, relay.pk, now)).toEqual({ ok: false, reason: 'invalid' });
    expect(verifyClaim('not-a-claim', relay.pk, now)).toEqual({ ok: false, reason: 'invalid' });
    expect(readClaim('h43.1.zz.1.0.00')).toBeNull();
  });

  test('a targeted claim needs the target to vouch for another joiner', () => {
    const target = key();
    const joiner = key();
    const claim = mintClaim({ relaySecretKey: relay.sk, to: target.pk, now });
    expect(readClaim(claim).to).toBe(target.pk);
    const proof = signClaimProof(claim, joiner.pk, target.sk);
    expect(verifyClaimProof(claim, joiner.pk, proof, target.pk)).toBe(true);
    // The proof binds the joiner and the claim.
    expect(verifyClaimProof(claim, key().pk, proof, target.pk)).toBe(false);
    expect(verifyClaimProof(mintClaim({ relaySecretKey: relay.sk, to: target.pk, now }), joiner.pk, proof, target.pk)).toBe(false);
    expect(verifyClaimProof(claim, joiner.pk, 'ab', target.pk)).toBe(false);
    expect(() => mintClaim({ relaySecretKey: relay.sk, to: 'not-a-key' })).toThrow(/target/);
  });
});

describe('relay-access: requests and NIP-11', () => {
  test('join and leave templates carry the NIP-70 tag; a join carries its claim and proof', () => {
    const join = joinRequestTemplate({ claim: 'c', proof: 'p' }, 5);
    expect(join).toEqual({ kind: NIP43_JOIN_KIND, created_at: 5, tags: [['-'], ['claim', 'c'], ['proof', 'p']], content: '' });
    expect(isProtected(join)).toBe(true);
    expect(tagValue(join, 'claim')).toBe('c');
    expect(joinRequestTemplate({ claim: 'c' }, 5).tags).toEqual([['-'], ['claim', 'c']]);
    const leave = leaveRequestTemplate(6);
    expect(leave).toEqual({ kind: NIP43_LEAVE_KIND, created_at: 6, tags: [['-']], content: '' });
    expect(isProtected({ tags: [['-', 'x']] })).toBe(false);
  });

  test('the NIP-11 URL and the NIP-43 advertisement', () => {
    expect(relayInfoUrl('wss://relay.acme.example/x')).toBe('https://relay.acme.example/x');
    expect(relayInfoUrl('ws://127.0.0.1:7778')).toBe('http://127.0.0.1:7778');
    const self = key().pk;
    expect(supportsNip43({ supported_nips: [1, 42, 43], self })).toBe(true);
    expect(supportsNip43({ supported_nips: [1, 42], self })).toBe(false);
    expect(supportsNip43({ supported_nips: [43] })).toBe(false);
    expect(supportsNip43(null)).toBe(false);
  });
});
