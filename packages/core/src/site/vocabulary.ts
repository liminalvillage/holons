// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The words sites describe their needs and offers with. A need meets an
// offer only when category and unit are the same (`findOpportunities`), so
// every site has to pick from one list: a misspelt word can never match.

/** What a need or an offer is about. */
export const SITE_CATEGORIES = ['food', 'plants', 'tools', 'materials', 'furniture', 'space', 'lodging', 'transport', 'skills', 'teaching', 'care', 'art', 'other'] as const;
/** What it is counted in: `one` counts whole things. */
export const SITE_UNITS = ['one', 'hour', 'day', 'night', 'kg', 'l', 'm2', 'bag', 'bale', 'seat'] as const;

export type SiteCategory = (typeof SITE_CATEGORIES)[number];
export type SiteUnit = (typeof SITE_UNITS)[number];

const UNIT_SYNONYMS: Record<string, SiteUnit> = {
  kilo: 'kg', kilos: 'kg', kgs: 'kg', kilogram: 'kg', kilograms: 'kg',
  litre: 'l', litres: 'l', liter: 'l', liters: 'l', litri: 'l', litro: 'l',
  piece: 'one', pieces: 'one', pcs: 'one', pc: 'one', each: 'one', item: 'one', items: 'one',
  hours: 'hour', h: 'hour', days: 'day', nights: 'night',
  sqm: 'm2', 'm²': 'm2', bags: 'bag', bales: 'bale', seats: 'seat',
};

const CATEGORY_SYNONYMS: Record<string, SiteCategory> = { material: 'materials', tool: 'tools', plant: 'plants', skill: 'skills' };

const clean = (word: unknown): string => (typeof word === 'string' ? word.trim().toLowerCase() : '');

/** The shared category a word stands for, or undefined. */
export function siteCategory(word: unknown): SiteCategory | undefined {
  const w = clean(word);
  return (SITE_CATEGORIES as readonly string[]).includes(w) ? (w as SiteCategory) : Object.hasOwn(CATEGORY_SYNONYMS, w) ? CATEGORY_SYNONYMS[w] : undefined;
}

/** The shared unit a word stands for (`kilos` is `kg`), or undefined. */
export function siteUnit(word: unknown): SiteUnit | undefined {
  const w = clean(word);
  return (SITE_UNITS as readonly string[]).includes(w) ? (w as SiteUnit) : Object.hasOwn(UNIT_SYNONYMS, w) ? UNIT_SYNONYMS[w] : undefined;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** The word of `list` a typo was most likely meant as, if one is close enough. */
export function nearestWord(word: unknown, list: readonly string[]): string | undefined {
  const w = clean(word);
  if (!w) return undefined;
  let best: string | undefined;
  let score = Infinity;
  for (const c of list) {
    const d = distance(w, c);
    if (d < score) [best, score] = [c, d];
  }
  return score <= Math.max(1, Math.floor(w.length / 3)) ? best : undefined;
}
