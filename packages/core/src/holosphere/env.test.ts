// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { resolveEnvironment, defaultNamespace, assertNamespaceAllowed } from './env.js';

describe('holosphere env isolation', () => {
  it('unset HOLONS_ENV is legacy production', () => {
    expect(resolveEnvironment({})).toBe('production');
    expect(() => assertNamespaceAllowed('Holons', {})).not.toThrow();
  });
  it('rejects invalid values', () => {
    expect(() => resolveEnvironment({ HOLONS_ENV: 'prod' })).toThrow(/Invalid HOLONS_ENV/);
  });
  it('default namespace per env, HOLONS_APP wins', () => {
    expect(defaultNamespace({ HOLONS_ENV: 'development' })).toBe('HolonsDebug');
    expect(defaultNamespace({ HOLONS_ENV: 'staging' })).toBe('HolonsStaging');
    expect(defaultNamespace({ HOLONS_ENV: 'staging', HOLONS_APP: 'X' })).toBe('X');
  });
  it('blocks prod namespace outside production', () => {
    for (const e of ['development', 'staging']) {
      expect(() => assertNamespaceAllowed('Holons', { HOLONS_ENV: e })).toThrow(/Refusing/);
      expect(() => assertNamespaceAllowed('HolonsDebug', { HOLONS_ENV: e })).not.toThrow();
    }
  });
  it('allows override with HOLONS_ALLOW_PROD_WRITES=1', () => {
    expect(() =>
      assertNamespaceAllowed('Holons', { HOLONS_ENV: 'development', HOLONS_ALLOW_PROD_WRITES: '1' })
    ).not.toThrow();
  });
  it('production env allows prod namespace', () => {
    expect(() => assertNamespaceAllowed('Holons', { HOLONS_ENV: 'production' })).not.toThrow();
  });
});
