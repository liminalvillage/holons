// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { randomBytes } from '@noble/hashes/utils';
import { deriveNostrKeyFromEntropy } from './derive.js';
import {
  isPasskeySignIn,
  parsePasskeySignIn,
  passkeyLinkTemplates,
  passkeySignIn,
  signPasskeyLink,
  signPasskeyOpen,
  verifyPasskeyLink,
  verifyPasskeyOpen,
} from './passkey-signin.js';
import { parseSignerSubjectId } from './signer.js';

const key = () => deriveNostrKeyFromEntropy(randomBytes(32), 'passkey');
const URL_LINK = 'https://id.example.org/passkey/link';
const URL_OPEN = 'https://id.example.org/passkey/open';
const NOW = 1_800_000_000;

describe('the passkey sign-in spelling', () => {
  it('round-trips a pubkey and is no provider sign-in', () => {
    const k = key();
    const s = passkeySignIn(k.publicKey.toUpperCase());
    expect(s).toBe(`passkey:${k.publicKey}`);
    expect(parsePasskeySignIn(s)).toBe(k.publicKey);
    expect(isPasskeySignIn(s)).toBe(true);
    // Never a subject a key could be derived for.
    expect(parseSignerSubjectId(s)).toBeNull();
  });

  it('refuses anything that is not a 64-hex key', () => {
    expect(() => passkeySignIn('abc')).toThrow();
    expect(isPasskeySignIn('passkey:abc')).toBe(false);
    expect(isPasskeySignIn('email:a@b.c')).toBe(false);
    expect(isPasskeySignIn(`passkey:${'g'.repeat(64)}`)).toBe(false);
  });
});

describe('a passkey link', () => {
  const a = key();
  const p = key();
  const target = { url: URL_LINK, accountPubkey: a.publicKey, passkeyPubkey: p.publicKey };
  const signed = (now = NOW) => signPasskeyLink(target, { account: a.privateKey, passkey: p.privateKey }, now);

  it('verifies when both keys signed for each other', () => {
    const v = verifyPasskeyLink(signed(), { url: URL_LINK }, { now: NOW });
    expect(v).toMatchObject({ ok: true, accountPubkey: a.publicKey, passkeyPubkey: p.publicKey });
    if (v.ok) expect(new Set(v.ids).size).toBe(2);
  });

  it('refuses another address, an old proof, and a missing half', () => {
    expect(verifyPasskeyLink(signed(), { url: URL_OPEN }, { now: NOW }).ok).toBe(false);
    expect(verifyPasskeyLink(signed(NOW - 600), { url: URL_LINK }, { now: NOW }).ok).toBe(false);
    expect(verifyPasskeyLink({ account: signed().account }, { url: URL_LINK }, { now: NOW }).ok).toBe(false);
  });

  it('refuses halves that name someone else', () => {
    const other = key();
    // The passkey agreed to open ANOTHER account: its half cannot be reused here.
    const elsewhere = signPasskeyLink(
      { url: URL_LINK, accountPubkey: other.publicKey, passkeyPubkey: p.publicKey },
      { account: other.privateKey, passkey: p.privateKey },
      NOW,
    );
    const mixed = { account: signed().account, passkey: elsewhere.passkey };
    expect(verifyPasskeyLink(mixed, { url: URL_LINK }, { now: NOW })).toEqual({
      ok: false,
      reason: 'passkey names another account',
    });
    // The account named another passkey.
    const mixed2 = { account: elsewhere.account, passkey: signed().passkey };
    expect(verifyPasskeyLink(mixed2, { url: URL_LINK }, { now: NOW }).ok).toBe(false);
  });

  it('refuses a tampered event and a passkey that is the account key', () => {
    const s = signed();
    const forged = { ...s.account, tags: s.account.tags.map((t) => (t[0] === 'passkey' ? ['passkey', key().publicKey] : t)) };
    expect(verifyPasskeyLink({ account: forged, passkey: s.passkey }, { url: URL_LINK }, { now: NOW }).ok).toBe(false);
    expect(() => passkeyLinkTemplates({ url: URL_LINK, accountPubkey: a.publicKey, passkeyPubkey: a.publicKey })).toThrow();
  });
});

describe('a passkey open request', () => {
  const p = key();
  const device = key().publicKey;
  const target = { url: URL_OPEN, clientId: 'kronos', clientPubkey: device };

  it('verifies for the app and device key it names', () => {
    const v = verifyPasskeyOpen(signPasskeyOpen(target, p.privateKey, NOW), target, { now: NOW });
    expect(v).toMatchObject({ ok: true, passkeyPubkey: p.publicKey });
  });

  it('refuses another device key, another app, another address, an old one', () => {
    const proof = signPasskeyOpen(target, p.privateKey, NOW);
    expect(verifyPasskeyOpen(proof, { ...target, clientPubkey: key().publicKey }, { now: NOW }).ok).toBe(false);
    expect(verifyPasskeyOpen(proof, { ...target, clientId: 'kairos' }, { now: NOW }).ok).toBe(false);
    expect(verifyPasskeyOpen(proof, { ...target, url: URL_LINK }, { now: NOW }).ok).toBe(false);
    expect(verifyPasskeyOpen(proof, target, { now: NOW + 600 }).ok).toBe(false);
  });

  it('refuses a request sealed to the passkey itself', () => {
    const self = { ...target, clientPubkey: p.publicKey };
    expect(verifyPasskeyOpen(signPasskeyOpen(self, p.privateKey, NOW), self, { now: NOW }).ok).toBe(false);
  });
});
