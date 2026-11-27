// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { sharedTierDisclosure, tenantPublicInfo } from './disclosure.js';
import { resolveTenant } from './profile.js';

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

describe('tenantPublicInfo', () => {
  it('names the tier and carries the disclosure only when shared', () => {
    expect(tenantPublicInfo(resolveTenant({})).tier).toBe('community');
    expect(tenantPublicInfo(resolveTenant({ env: { ...ORG, HOLOSPHERE_RELAYS: 'wss://r.example' } })).tier).toBe('private');
    const s = tenantPublicInfo(resolveTenant({ env: { ...ORG, HOLONS_TENANT_RELAY: 'shared' } }));
    expect(s).toMatchObject({ tier: 'shared', relayMode: 'shared', id: 'acme' });
    expect(s.disclosure?.tier).toBe('shared');
  });
});
