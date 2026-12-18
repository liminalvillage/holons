// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import {
  emailSignIn,
  planAddSignIn,
  planSignIn,
  provenByEmailCode,
  provenByOidc,
  provenByTelegram,
  provenByChat,
  withProvenEmail,
  type KnownAccount,
} from './joining.js';

const GOOGLE = 'https://accounts.google.com';
const MS = 'https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0';
const acct = (n: string): KnownAccount => ({ account: `account:${n.repeat(32)}`, pubkey: n.repeat(64), status: 'active' });

function world(rows: Record<string, KnownAccount>) {
  return async (signIn: string) => rows[signIn] ?? null;
}

const google = (email: string, claims: Record<string, unknown> = {}) =>
  provenByOidc({ subject: `${GOOGLE}|g-123`, issuer: GOOGLE, email }, { email, email_verified: true, ...claims });

describe('what a provider proves', () => {
  it('an emailed code proves its address', () => {
    expect(provenByEmailCode(' Ann@Example.org ')).toEqual({ signIn: 'email:ann@example.org', vouchedEmail: 'ann@example.org', needsEmail: false });
    expect(emailSignIn('Ann@Example.org')).toBe('email:ann@example.org');
  });

  it('Google vouches for a gmail address and for its Workspace domains', () => {
    expect(google('ann@gmail.com')).toEqual({ signIn: `oidc:${GOOGLE}|g-123`, vouchedEmail: 'ann@gmail.com', needsEmail: false });
    expect(google('ann@acme.coop', { hd: 'acme.coop' }).vouchedEmail).toBe('ann@acme.coop');
    expect(google('Ann@Acme.coop', { hd: 'ACME.coop', email: 'Ann@Acme.coop' }).vouchedEmail).toBe('ann@acme.coop');
  });

  it('Google only claims any other address, and one it says is unverified', () => {
    // A Google account made with a Yahoo address: verified once, not run by Google.
    expect(google('ann@yahoo.com')).toEqual({ signIn: `oidc:${GOOGLE}|g-123`, claimedEmail: 'ann@yahoo.com', needsEmail: true });
    // A Workspace domain that is not the address's own.
    expect(google('ann@victim.org', { hd: 'attacker.example' }).vouchedEmail).toBeUndefined();
    expect(provenByOidc({ subject: `${GOOGLE}|g-1`, issuer: GOOGLE, email: 'ann@gmail.com' }, { email: 'ann@gmail.com', email_verified: false }).needsEmail).toBe(true);
    expect(provenByOidc({ subject: `${GOOGLE}|g-1`, issuer: GOOGLE, email: 'ann@gmail.com' }, { email: 'ann@gmail.com', email_verified: 'true' }).needsEmail).toBe(true);
    // The address must be the token's own `email` claim.
    expect(provenByOidc({ subject: `${GOOGLE}|g-1`, issuer: GOOGLE, email: 'ann@gmail.com' }, { email: 'other@gmail.com', email_verified: true }).needsEmail).toBe(true);
  });

  it('Microsoft never vouches, whatever its token says', () => {
    const ms = provenByOidc({ subject: `${MS}|oid-9`, issuer: MS, email: 'ceo@victim.org' }, { email: 'ceo@victim.org', email_verified: true, hd: 'victim.org' });
    expect(ms).toEqual({ signIn: `oidc:${MS}|oid-9`, claimedEmail: 'ceo@victim.org', needsEmail: true });
    // …nor does another issuer that merely looks like Google.
    const fake = 'https://accounts.google.com.evil.example';
    expect(provenByOidc({ subject: `${fake}|1`, issuer: fake, email: 'ann@gmail.com' }, { email: 'ann@gmail.com', email_verified: true }).needsEmail).toBe(true);
  });

  it('Telegram proves an id and no address', () => {
    expect(provenByTelegram(4242)).toEqual({ signIn: 'telegram:4242', needsEmail: false });
    expect(() => provenByTelegram('4242; drop')).toThrow();
  });
});

describe('where a sign-in goes', () => {
  it('a sign-in that opens an account enters it', async () => {
    const a = acct('a');
    expect(await planSignIn(provenByEmailCode('ann@example.org'), world({ 'email:ann@example.org': a }))).toEqual({ step: 'enter', account: a });
    // Even one that would otherwise have to prove an address.
    const ms = provenByOidc({ subject: `${MS}|oid-9`, issuer: MS, email: 'x@y.org' }, {});
    expect(await planSignIn(ms, world({ [`oidc:${MS}|oid-9`]: a }))).toEqual({ step: 'enter', account: a });
  });

  it('a first email sign-in opens an account', async () => {
    expect(await planSignIn(provenByEmailCode('ann@example.org'), world({}))).toEqual({ step: 'open', signIn: 'email:ann@example.org', also: [] });
  });

  it('Google with a vouched address joins the account that address opens', async () => {
    const a = acct('a');
    expect(await planSignIn(google('ann@gmail.com'), world({ 'email:ann@gmail.com': a }))).toEqual({
      step: 'join',
      account: a,
      link: `oidc:${GOOGLE}|g-123`,
    });
  });

  it('Google first, email later: the account is opened with both ways in', async () => {
    expect(await planSignIn(google('ann@gmail.com'), world({}))).toEqual({
      step: 'open',
      signIn: `oidc:${GOOGLE}|g-123`,
      also: ['email:ann@gmail.com'],
    });
  });

  it('a Microsoft token with someone else\'s address joins nothing: it must prove an address', async () => {
    const victim = acct('v');
    const ms = provenByOidc({ subject: `${MS}|oid-9`, issuer: MS, email: 'ceo@victim.org' }, { email: 'ceo@victim.org', email_verified: true });
    expect(await planSignIn(ms, world({ 'email:ceo@victim.org': victim }))).toEqual({ step: 'prove-email', suggest: 'ceo@victim.org' });
    // Having proved an address of their OWN by code, that is the one that counts.
    const proved = withProvenEmail(ms, 'mallory@evil.example');
    expect(await planSignIn(proved, world({ 'email:ceo@victim.org': victim }))).toEqual({
      step: 'open',
      signIn: `oidc:${MS}|oid-9`,
      also: ['email:mallory@evil.example'],
    });
    // And the real owner, proving the address, joins their account.
    expect(await planSignIn(withProvenEmail(ms, 'ceo@victim.org'), world({ 'email:ceo@victim.org': victim }))).toEqual({
      step: 'join',
      account: victim,
      link: `oidc:${MS}|oid-9`,
    });
  });

  it('a claimed Google address proves itself by code like Microsoft', async () => {
    expect(await planSignIn(google('ann@yahoo.com'), world({ 'email:ann@yahoo.com': acct('a') }))).toEqual({ step: 'prove-email', suggest: 'ann@yahoo.com' });
  });

  it('Telegram opens its own account and joins nothing by itself', async () => {
    expect(await planSignIn(provenByTelegram(4242), world({ 'email:ann@example.org': acct('a') }))).toEqual({ step: 'open', signIn: 'telegram:4242', also: [] });
  });
});

describe('adding a way in while signed in', () => {
  it('links a free sign-in, recognises its own, and never takes another account\'s', async () => {
    const a = acct('a');
    const b = acct('b');
    const rows = world({ 'email:ann@example.org': a, 'telegram:7': b });
    expect(await planAddSignIn(a.account, 'telegram:4242', rows)).toEqual({ step: 'link', signIn: 'telegram:4242' });
    expect(await planAddSignIn(a.account, 'email:ann@example.org', rows)).toEqual({ step: 'already' });
    expect(await planAddSignIn(a.account, 'telegram:7', rows)).toEqual({ step: 'taken' });
  });

  it('a chat account is like Telegram: no address, and it opens its own account', async () => {
    const wa = provenByChat('whatsapp', ' 12345@lid ');
    expect(wa).toEqual({ signIn: 'whatsapp:12345@lid', needsEmail: false });
    expect(provenByChat('signal', 'ABC-DEF').signIn).toBe('signal:abc-def');
    expect(() => provenByChat('whatsapp', ' ')).toThrow();
    const rows = world({ 'email:ann@example.org': acct('a') });
    expect(await planSignIn(wa, rows)).toEqual({ step: 'open', signIn: 'whatsapp:12345@lid', also: [] });
  });
});
