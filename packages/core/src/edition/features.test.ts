// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import {
  enabledFeatures,
  featureEnabled,
  parseEdition,
  parseFeatureOverrides,
  resolveEdition,
  surfaceEnabled,
} from './features.js';

describe('parseEdition', () => {
  it('is the one edition parser: org and its spellings, else undefined', () => {
    expect(parseEdition('org')).toBe('org');
    expect(parseEdition(' Business ')).toBe('org');
    expect(parseEdition('organization')).toBe('org');
    expect(parseEdition('community')).toBe('community');
    expect(parseEdition('enterprise')).toBeUndefined();
    expect(parseEdition(undefined)).toBeUndefined();
  });
});

describe('resolveEdition', () => {
  it('defaults to community', () => {
    expect(resolveEdition({})).toBe('community');
    expect(resolveEdition({ envDefault: 'bogus' })).toBe('community');
  });
  it('env default applies, holon setting wins', () => {
    expect(resolveEdition({ envDefault: 'org' })).toBe('org');
    expect(resolveEdition({ envDefault: 'org', settings: { edition: 'community' } })).toBe('community');
    expect(resolveEdition({ settings: { edition: 'org' } })).toBe('org');
    expect(resolveEdition({ envDefault: 'org', settings: { edition: 'x' } })).toBe('org');
  });
});

describe('featureEnabled', () => {
  it('community shows everything (unchanged default)', () => {
    expect(enabledFeatures('community')).toHaveLength(15);
    expect(enabledFeatures('community')).not.toContain('admin');
  });
  it('org hides on-chain, lunations, hex, dna, library, scoring, leaderboards', () => {
    for (const id of ['onchain', 'lunations', 'hexScales', 'dna', 'library', 'scoring', 'leaderboards', 'offers'] as const) {
      expect(featureEnabled('org', id)).toBe(false);
    }
    expect(featureEnabled('org', 'budgets')).toBe(true);
    expect(featureEnabled('org', 'tasks')).toBe(true);
  });
  it('admin can opt in to scoring and library in org', () => {
    expect(featureEnabled('org', 'scoring', { scoring: true })).toBe(true);
    expect(featureEnabled('org', 'library', { library: true })).toBe(true);
    expect(featureEnabled('org', 'offers', { offers: true })).toBe(true);
    expect(surfaceEnabled('org', 'offers')).toBe(false);
  });
  it('non-toggleable features ignore overrides (on-chain stays off in org)', () => {
    expect(featureEnabled('org', 'onchain', { onchain: true })).toBe(false);
    expect(featureEnabled('community', 'tasks', { tasks: false })).toBe(true);
  });
  it('unknown feature is off', () => {
    expect(featureEnabled('org', 'nope' as never)).toBe(false);
  });
});

describe('surfaceEnabled', () => {
  it('gates kiosk tabs through the registry', () => {
    expect(surfaceEnabled('org', 'status')).toBe(false);
    expect(surfaceEnabled('org', 'flows')).toBe(true);
    expect(surfaceEnabled('org', 'library')).toBe(false);
    expect(surfaceEnabled('org', 'library', { library: true })).toBe(true);
    expect(surfaceEnabled('community', 'status')).toBe(true);
    // Stock is inventory, not the library: a company keeps it.
    expect(surfaceEnabled('org', 'stock')).toBe(true);
  });
  it('gates web routes: on-chain editor and map hidden in org, budget view kept', () => {
    expect(surfaceEnabled('org', 'flow')).toBe(false);
    expect(surfaceEnabled('org', 'contracts')).toBe(false);
    expect(surfaceEnabled('org', 'map')).toBe(false);
    expect(surfaceEnabled('org', 'flows')).toBe(true);
    expect(surfaceEnabled('community', 'flow')).toBe(true);
  });
  it('shows the organization admin area in org only', () => {
    expect(surfaceEnabled('org', 'admin')).toBe(true);
    expect(surfaceEnabled('community', 'admin')).toBe(false);
    expect(surfaceEnabled('community', 'admin', { admin: true })).toBe(false);
  });
  it('shows shared purchases and vouchers in org, where an admin may switch them off', () => {
    for (const surface of ['purchases', 'vouchers']) {
      expect(surfaceEnabled('org', surface)).toBe(true);
      expect(surfaceEnabled('org', surface, { purchasing: false, vouchers: false })).toBe(false);
      expect(surfaceEnabled('community', surface)).toBe(false);
    }
  });
  it('unlisted surfaces are visible', () => {
    expect(surfaceEnabled('org', 'whatever')).toBe(true);
  });
});

describe('parseFeatureOverrides', () => {
  it('keeps only known boolean entries', () => {
    expect(parseFeatureOverrides({ library: true, scoring: 'yes', zzz: true })).toEqual({ library: true });
    expect(parseFeatureOverrides(null)).toEqual({});
  });
});
