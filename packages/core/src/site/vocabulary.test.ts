// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { SITE_CATEGORIES, SITE_UNITS, nearestWord, siteCategory, siteUnit } from './vocabulary.js';

describe('the shared words', () => {
  it('takes its own words in any case', () => {
    for (const c of SITE_CATEGORIES) expect(siteCategory(c.toUpperCase())).toBe(c);
    for (const u of SITE_UNITS) expect(siteUnit(` ${u} `)).toBe(u);
  });

  it('knows the usual other ways to write a unit', () => {
    expect(['kilos', 'kilo', 'kgs'].map(siteUnit)).toEqual(['kg', 'kg', 'kg']);
    expect(['litres', 'liters', 'litri'].map(siteUnit)).toEqual(['l', 'l', 'l']);
    expect(['pieces', 'pcs', 'each', 'hours', 'days', 'nights', 'sqm', 'm²'].map(siteUnit)).toEqual(['one', 'one', 'one', 'hour', 'day', 'night', 'm2', 'm2']);
    expect(siteCategory('material')).toBe('materials');
  });

  it('refuses anything else, and names the word that was likely meant', () => {
    for (const bad of ['materails', 'stuff', '', null, 7, 'constructor', 'toString']) expect(siteCategory(bad)).toBeUndefined();
    for (const bad of ['tonnes', 'hasOwnProperty', '__proto__']) expect(siteUnit(bad)).toBeUndefined();
    expect(nearestWord('materails', SITE_CATEGORIES)).toBe('materials');
    expect(nearestWord('hous', SITE_UNITS)).toBe('hour');
    expect(nearestWord('banana', SITE_CATEGORIES)).toBeUndefined();
  });
});
