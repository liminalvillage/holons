// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { DEFAULT_RELAYS } from '../holosphere/relays.js';
import { communityTenant, resolveTenant } from './profile.js';

const ORG_ENV = { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLOSPHERE_RELAYS: 'wss://relay.acme.example' };

describe('resolveTenant', () => {
  it('no env, no config: the community profile — behaviour unchanged', () => {
    expect(resolveTenant()).toEqual({
      edition: 'community',
      id: null,
      relays: [...DEFAULT_RELAYS],
      relayAuth: false,
      sealByDefault: false,
      publication: { federation: true, h3: true, projections: true },
    });
    expect(communityTenant()).toEqual(resolveTenant({}));
  });

  it('a community deployment keeps its own relays and may opt into AUTH', () => {
    const t = resolveTenant({ env: { HOLOSPHERE_RELAYS: 'wss://a.example', HOLOSPHERE_RELAY_AUTH: 'wss://a.example' } });
    expect(t.relays).toEqual(['wss://a.example']);
    expect(t.relayAuth).toEqual(['wss://a.example']);
    expect(t.sealByDefault).toBe(false);
  });

  it('an org tenant: own relay, AUTH to it, sealed by default, nothing public', () => {
    expect(resolveTenant({ env: ORG_ENV })).toEqual({
      edition: 'org',
      id: 'acme',
      relays: ['wss://relay.acme.example'],
      relayAuth: true,
      sealByDefault: true,
      publication: { federation: false, h3: false, projections: false },
    });
  });

  it('an admin enables channels one by one', () => {
    const t = resolveTenant({ env: { ...ORG_ENV, HOLONS_PUBLISH: 'federation' } });
    expect(t.publication).toEqual({ federation: true, h3: false, projections: false });
    expect(resolveTenant({ env: { ...ORG_ENV, HOLONS_PUBLISH: 'all' } }).publication).toEqual({ federation: true, h3: true, projections: true });
    expect(() => resolveTenant({ env: { ...ORG_ENV, HOLONS_PUBLISH: 'everything' } })).toThrow(/unknown publication channel/);
  });

  it('fails closed on a misconfigured org tenant', () => {
    expect(() => resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme' } })).toThrow(/its own relay/);
    expect(() => resolveTenant({ env: { HOLONS_EDITION: 'org', HOLOSPHERE_RELAYS: 'wss://r.example' } })).toThrow(/needs an id/);
    expect(() => resolveTenant({ env: { ...ORG_ENV, HOLONS_TENANT: 'Acme Coop!' } })).toThrow(/slug/);
    expect(() => resolveTenant({ env: { HOLONS_EDITION: 'enterprise' } })).toThrow(/unknown edition/);
  });

  it('reads a config object, overlaid by the env; a Vite prefix; the JSON env form', () => {
    const config = { edition: 'org', id: 'acme', relays: ['wss://from-config.example'], publish: { h3: true } };
    expect(resolveTenant({ config }).relays).toEqual(['wss://from-config.example']);
    expect(resolveTenant({ config }).publication).toEqual({ federation: false, h3: true, projections: false });
    expect(resolveTenant({ config, env: { HOLOSPHERE_RELAYS: 'wss://from-env.example' } }).relays).toEqual(['wss://from-env.example']);
    const vite = resolveTenant({ prefix: 'VITE_', env: { VITE_HOLONS_EDITION: 'org', VITE_HOLONS_TENANT: 'acme', VITE_HOLOSPHERE_RELAYS: 'wss://v.example', HOLONS_EDITION: 'community' } });
    expect(vite.edition).toBe('org');
    expect(vite.relays).toEqual(['wss://v.example']);
    const json = resolveTenant({ env: { HOLONS_TENANT_CONFIG: JSON.stringify({ edition: 'org', id: 'acme', relays: 'wss://j.example', relayAuth: 'none' }) } });
    expect(json.relays).toEqual(['wss://j.example']);
    expect(json.relayAuth).toBe(false);
    expect(() => resolveTenant({ env: { HOLONS_TENANT_CONFIG: '[1]' } })).toThrow(/not a JSON object/);
  });
});
