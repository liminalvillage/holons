// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { sharedTierDisclosure, tenantPublicInfo } from './disclosure.js';
import { resolveTenant } from './profile.js';
import { APPEND_LENSES } from '../holosphere/factory.js';
import { HOLONS_REGISTRY_TABLE } from '../holosphere/registry.js';
import { NEVER_PRIVATE_LENSES } from '../privacy/types.js';

const ORG = { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme' };

describe('sharedTierDisclosure', () => {
  it('is stated for the shared tier only', () => {
    const d = sharedTierDisclosure(resolveTenant({ env: { ...ORG, HOLONS_TENANT_RELAY: 'shared' } }));
    expect(d?.tier).toBe('shared');
    expect(d?.encrypted.length).toBeGreaterThan(0);
    expect(d?.visible.join(' ')).toMatch(/tags/);
    expect(sharedTierDisclosure(resolveTenant({ env: { ...ORG, HOLOSPHERE_RELAYS: 'wss://r.example' } }))).toBeNull();
    expect(sharedTierDisclosure(resolveTenant({}))).toBeNull();
  });
});

describe('sharedTierDisclosure is accurate', () => {
  const d = sharedTierDisclosure(resolveTenant({ env: { ...ORG, HOLONS_TENANT_RELAY: 'shared' } }))!;
  it('names every lens a shared-tier instance writes in the clear', () => {
    // Never-private lenses, append-only logs (they cannot be sealed) and the
    // global holon registry (a global table is never sealed) all reach the
    // shared relay as plaintext.
    for (const lens of [...NEVER_PRIVATE_LENSES, ...APPEND_LENSES, HOLONS_REGISTRY_TABLE]) {
      expect(d.plainLenses).toContain(lens);
    }
  });
  it('says so in words a customer reads', () => {
    const text = d.visible.join(' ');
    expect(text).toMatch(/registry/i);
    expect(text).toMatch(/invit/i);
    expect(text).toMatch(/fund|governance|vote/i);
  });
});

describe('sharedTierDisclosure follows the publication policy', () => {
  const shared = (publish?: string) =>
    sharedTierDisclosure(resolveTenant({ env: { ...ORG, HOLONS_TENANT_RELAY: 'shared', HOLONS_PUBLISH: publish } }))!.visible.join(' ');
  it('says every channel is off by default', () => {
    const text = shared();
    expect(text).toMatch(/through federation, scalespace and public projections \(they are off\)/);
    expect(text).not.toMatch(/divisions/);
  });
  it('names connections between organizations once federation is on, and stops calling it off', () => {
    const text = shared('federation');
    expect(text).toMatch(/divisions and other connected organizations/);
    expect(text).toMatch(/through scalespace and public projections \(they are off\)/);
    expect(text).not.toMatch(/through federation/);
  });
});

describe('tenantPublicInfo', () => {
  it('names the tier and carries the disclosure only when shared', () => {
    expect(tenantPublicInfo(resolveTenant({})).tier).toBe('community');
    expect(tenantPublicInfo(resolveTenant({ env: { ...ORG, HOLOSPHERE_RELAYS: 'wss://r.example' } })).tier).toBe('private');
    const s = tenantPublicInfo(resolveTenant({ env: { ...ORG, HOLONS_TENANT_RELAY: 'shared' } }));
    expect(s).toMatchObject({ tier: 'shared', relayMode: 'shared', id: 'acme' });
    expect(s.disclosure?.tier).toBe('shared');
  });
});
