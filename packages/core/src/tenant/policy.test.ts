// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { HoloSphere } from 'holosphere';
import { resolveTenant } from './profile.js';
import { DEFAULT_RELAYS } from '../holosphere/relays.js';
import { assertPublicationAllowed, isOrgEdition, isSharedTenant, publicationAllowed, tenantFactoryOptions, tenantHoloSphereConfig, tenantOf } from './policy.js';

const org = resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLOSPHERE_RELAYS: 'wss://relay.acme.example', HOLONS_PUBLISH: 'h3' } });
const hsWith = (tenant?: unknown) => ({ config: tenant ? { tenant } : {} }) as unknown as HoloSphere;

describe('tenant policy', () => {
  it('an instance without a profile is the community edition', () => {
    expect(tenantOf(hsWith()).edition).toBe('community');
    expect(tenantOf(null).edition).toBe('community');
    expect(isOrgEdition(hsWith())).toBe(false);
    for (const ch of ['federation', 'h3', 'projections'] as const) expect(publicationAllowed(hsWith(), ch)).toBe(true);
    expect(() => assertPublicationAllowed(hsWith(), 'federation')).not.toThrow();
  });

  it('an org instance answers from its profile', () => {
    const hs = hsWith(org);
    expect(isOrgEdition(hs)).toBe(true);
    expect(publicationAllowed(hs, 'federation')).toBe(false);
    expect(publicationAllowed(hs, 'h3')).toBe(true);
    expect(() => assertPublicationAllowed(hs, 'federation')).toThrow(/federation is off/);
  });

  it('translates a profile into HoloSphere config', () => {
    expect(tenantHoloSphereConfig(org)).toEqual({
      relays: ['wss://relay.acme.example'],
      auth: true,
      sealByDefault: true,
      publication: { federation: false, h3: true },
      projections: false,
      nip43: true,
    });
  });

  it('the shared tier: community relays, AUTH when asked, NIP-43 off, still sealed and closed', () => {
    const shared = resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLONS_TENANT_RELAY: 'shared' } });
    expect(isSharedTenant(hsWith(shared))).toBe(true);
    expect(isSharedTenant(hsWith(org))).toBe(false);
    expect(isSharedTenant(hsWith())).toBe(false);
    expect(tenantHoloSphereConfig(shared)).toEqual({
      relays: [...DEFAULT_RELAYS],
      auth: true,
      sealByDefault: true,
      publication: { federation: false, h3: false },
      projections: false,
      nip43: false,
    });
    expect(tenantFactoryOptions({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLONS_TENANT_RELAY: 'shared' } }).tenant?.relayMode).toBe('shared');
  });
});

describe('tenantFactoryOptions', () => {
  it('a plain community deployment gets its relays and no profile (instance built as before)', () => {
    expect(tenantFactoryOptions({ env: {} })).toEqual({ relays: [...DEFAULT_RELAYS] });
    expect(tenantFactoryOptions({ env: { HOLOSPHERE_RELAYS: 'wss://a.example' } })).toEqual({ relays: ['wss://a.example'] });
  });

  it('a surface override wins over the tenant relays', () => {
    expect(tenantFactoryOptions({ env: { HOLOSPHERE_RELAYS: 'wss://a.example' }, relays: 'wss://kiosk.example' }).relays).toEqual(['wss://kiosk.example']);
    expect(tenantFactoryOptions({ env: { HOLOSPHERE_RELAYS: 'wss://a.example' }, relays: '' }).relays).toEqual(['wss://a.example']);
  });

  it('an org tenant (or a community one with AUTH) carries the profile', () => {
    const o = tenantFactoryOptions({ prefix: 'VITE_', env: { VITE_HOLONS_EDITION: 'org', VITE_HOLONS_TENANT: 'acme', VITE_HOLOSPHERE_RELAYS: 'wss://r.example' } });
    expect(o.relays).toEqual(['wss://r.example']);
    expect(o.tenant?.edition).toBe('org');
    expect(tenantFactoryOptions({ env: { HOLOSPHERE_RELAY_AUTH: 'all' } }).tenant?.relayAuth).toBe(true);
    expect(() => tenantFactoryOptions({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme' } })).toThrow(/its own relay/);
  });
});
