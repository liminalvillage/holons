// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import {
  resolveAuthPolicy,
  authPolicyFromEnv,
  isMethodAllowed,
  isEmailAllowed,
  publicAuthConfig,
  DEFAULT_PUBLIC_AUTH_CONFIG,
} from './policy.js';
import { BUSINESS_SESSION_POLICY, COMMUNITY_SESSION_POLICY } from './session.js';

const allConfigured = {
  telegram: true,
  email: true,
  oidcProviders: [{ id: 'google', label: 'Google' }],
};

describe('community edition (default)', () => {
  it('keeps today’s behaviour when no env is set', () => {
    const p = authPolicyFromEnv({});
    expect(p.edition).toBe('community');
    expect(p.custodialOnly).toBe(false);
    expect(p.allowKeyExport).toBe(true);
    expect(p.session).toEqual(COMMUNITY_SESSION_POLICY);
    expect(p.keyCustody).toBe('derived');
    for (const m of ['telegram', 'passkey', 'nostr', 'ethereum'] as const) expect(isMethodAllowed(p, m)).toBe(true);
  });

  it('only advertises configured methods — an unconfigured server looks like before', () => {
    const cfg = publicAuthConfig(authPolicyFromEnv({}), { telegram: true, email: false, oidcProviders: [] });
    expect(cfg).toEqual(DEFAULT_PUBLIC_AUTH_CONFIG);
  });
});

describe('org (business) edition', () => {
  it('signs in by key (Holons ID, passkey, own key), allows key export and shortens sessions', () => {
    const p = authPolicyFromEnv({ HOLONS_EDITION: 'org' });
    expect(p.custodialOnly).toBe(false);
    expect(p.allowKeyExport).toBe(true);
    expect(p.session).toEqual(BUSINESS_SESSION_POLICY);
    expect(p.keyCustody).toBe('signer');
    expect(isMethodAllowed(p, 'nostr')).toBe(true);
    expect(isMethodAllowed(p, 'passkey')).toBe(true);
    expect(isMethodAllowed(p, 'telegram')).toBe(false);
    expect(isMethodAllowed(p, 'ethereum')).toBe(false);
    expect(publicAuthConfig(p, allConfigured)).toEqual({
      edition: 'org',
      methods: ['email', 'oidc', 'passkey', 'nostr'],
      oidcProviders: [{ id: 'google', label: 'Google' }],
      allowKeyExport: true,
      custodialOnly: false,
    });
  });

  it('reads the web edition variable too; business spells org, unknown names stay community', () => {
    expect(authPolicyFromEnv({ VITE_HOLONS_EDITION: 'org' }).edition).toBe('org');
    expect(authPolicyFromEnv({ HOLONS_EDITION: 'business' }).edition).toBe('org');
    expect(authPolicyFromEnv({ HOLONS_EDITION: 'enterprise' }).edition).toBe('community');
  });

  it('custodial-only, when a deployment asks for it, beats an explicit method list', () => {
    const p = authPolicyFromEnv({ HOLONS_EDITION: 'org', AUTH_CUSTODIAL_ONLY: 'true', AUTH_METHODS: 'email,telegram,nostr' });
    expect(p.allowKeyExport).toBe(false);
    expect(publicAuthConfig(p, allConfigured).methods).toEqual(['telegram', 'email']);
  });

  it('an explicit method list narrows the defaults', () => {
    const p = authPolicyFromEnv({ HOLONS_EDITION: 'org', AUTH_METHODS: 'email,passkey' });
    expect(isMethodAllowed(p, 'passkey')).toBe(true);
    expect(isMethodAllowed(p, 'nostr')).toBe(false);
    expect(isMethodAllowed(p, 'ethereum')).toBe(false);
  });
});

describe('key custody mode', () => {
  it('org keys live in the NIP-46 signer unless a deployment opts back into derivation', () => {
    expect(authPolicyFromEnv({ HOLONS_EDITION: 'org' }).keyCustody).toBe('signer');
    expect(authPolicyFromEnv({}).keyCustody).toBe('derived');
    // KEY_CUSTODY is the one switch: an adapter name derives here, `signer` doesn't.
    for (const k of ['env', 'aws-kms', 'gcp-kms'])
      expect(authPolicyFromEnv({ HOLONS_EDITION: 'org', KEY_CUSTODY: k }).keyCustody).toBe('derived');
    expect(authPolicyFromEnv({ KEY_CUSTODY: 'signer' }).keyCustody).toBe('signer');
    // The retired AUTH_KEY_CUSTODY is not read.
    expect(authPolicyFromEnv({ HOLONS_EDITION: 'org', AUTH_KEY_CUSTODY: 'derived' }).keyCustody).toBe('signer');
  });
});

describe('overrides', () => {
  it('reads session lifetimes and email domains', () => {
    const p = authPolicyFromEnv({
      AUTH_SESSION_IDLE_TTL_S: '3600',
      AUTH_SESSION_MAX_AGE_S: '86400',
      AUTH_EMAIL_DOMAINS: ' Acme.coop, acme.it ,',
    });
    expect(p.session).toEqual({ idleTtlS: 3600, absoluteTtlS: 86400 });
    expect(p.emailDomains).toEqual(['acme.coop', 'acme.it']);
    expect(isEmailAllowed(p, 'X@ACME.coop')).toBe(true);
    expect(isEmailAllowed(p, 'x@gmail.com')).toBe(false);
    expect(isEmailAllowed(p, 'nope')).toBe(false);
  });

  it('ignores junk numbers and keeps the edition default', () => {
    const p = resolveAuthPolicy({ session: { idleTtlS: -5, absoluteTtlS: Number.NaN } });
    expect(p.session).toEqual(COMMUNITY_SESSION_POLICY);
    expect(isEmailAllowed(p, 'anyone@anywhere.org')).toBe(true);
  });

  it('custodial-only on community turns self-custody off and export off by default', () => {
    const p = authPolicyFromEnv({ AUTH_CUSTODIAL_ONLY: 'true' });
    expect(p.edition).toBe('community');
    expect(isMethodAllowed(p, 'telegram')).toBe(true);
    expect(isMethodAllowed(p, 'ethereum')).toBe(false);
    expect(p.allowKeyExport).toBe(false);
  });
});
