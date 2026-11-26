// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parseHolonSettings } from './index.js';

describe('parseHolonSettings edition fields', () => {
  it('passes through a valid edition and boolean feature toggles only', () => {
    const s = parseHolonSettings({ id: 'h', edition: 'org', features: { library: true, scoring: 'x' } });
    expect(s.edition).toBe('org');
    expect(s.features).toEqual({ library: true });
  });
  it('omits them when absent or invalid (community default unchanged)', () => {
    const s = parseHolonSettings({ id: 'h', edition: 'bogus' });
    expect('edition' in s).toBe(false);
    expect('features' in s).toBe(false);
  });
});
