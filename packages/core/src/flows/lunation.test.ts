// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The accuracy of this module is pinned to `lune`, the same implementation the
// kiosk timeline draws its moons with. `lune` is CommonJS and stays a
// devDependency: core ships the maths itself (see `lunation.ts`), and these
// tests are what keep the port honest.

import { describe, expect, it } from 'vitest';
import lune from 'lune';
import {
  LUNAR_DAY_PROMPTS,
  SYNODIC_MONTH_DAYS,
  lunarDayPrompt,
  lunarPositionAt,
  lunationAt,
} from './lunation.js';

const DAY = 86400000;
const MINUTE = 60000;

/** Two years of sample moments, roughly one per cycle. */
const samples = Array.from({ length: 24 }, (_, i) =>
  Math.round(Date.UTC(2026, 0, 3) + i * SYNODIC_MONTH_DAYS * DAY),
);

describe('lunationAt', () => {
  it('finds the same new moons as the reference implementation', () => {
    for (const ts of samples) {
      const cycle = lunationAt(ts);
      const reference = lune.phase_hunt(new Date(ts));
      expect(Math.abs(cycle.from - reference.new_date.getTime())).toBeLessThan(MINUTE);
      expect(Math.abs(cycle.to + 1 - reference.nextnew_date.getTime())).toBeLessThan(MINUTE);
    }
  });

  it('contains the moment it was asked about', () => {
    for (const ts of samples) {
      const cycle = lunationAt(ts);
      expect(cycle.from).toBeLessThanOrEqual(ts);
      expect(cycle.to).toBeGreaterThanOrEqual(ts);
    }
  });

  it('runs about a synodic month', () => {
    for (const ts of samples) {
      const cycle = lunationAt(ts);
      const days = (cycle.to + 1 - cycle.from) / DAY;
      // Real cycles wander either side of the mean by a few hours.
      expect(days).toBeGreaterThan(29.2);
      expect(days).toBeLessThan(29.9);
    }
  });

  it('tiles time without a gap or an overlap, numbering as it goes', () => {
    let cycle = lunationAt(samples[0]);
    for (let i = 0; i < 24; i++) {
      const next = lunationAt(cycle.to + 1);
      // The next cycle opens on the millisecond the last one closes.
      expect(next.from).toBe(cycle.to + 1);
      expect(next.index).toBe(cycle.index + 1);
      // …and stepping back from it lands on the cycle we came from.
      expect(lunationAt(cycle.from - 1).index).toBe(cycle.index - 1);
      cycle = next;
    }
  });

  it('is numbered as the community counts', () => {
    // Lunation 84 opened with the new moon of 10 October 2026, 15:50 UTC.
    expect(lunationAt(Date.UTC(2026, 10, 2)).index).toBe(84);
    expect(lunationAt(Date.UTC(2026, 9, 10)).index).toBe(83); // midnight, before the new moon
    expect(lunationAt(Date.UTC(2026, 9, 10, 16)).index).toBe(84);
    expect(lunationAt(Date.UTC(2026, 10, 10)).index).toBe(85);
  });

  it('is stable exactly on a boundary', () => {
    const cycle = lunationAt(samples[0]);
    // The opening instant belongs to the cycle it opens, not the one before.
    expect(lunationAt(cycle.from).index).toBe(cycle.index);
    expect(lunationAt(cycle.to).index).toBe(cycle.index);
  });
});

describe('lunarPositionAt', () => {
  it('finds the same full moon and age as the reference implementation', () => {
    for (const ts of samples) {
      const here = lunarPositionAt(ts);
      const reference = lune.phase_hunt(new Date(ts));
      expect(Math.abs(here.fullMoon - reference.full_date.getTime())).toBeLessThan(MINUTE);
      expect(Math.abs(here.nextNewMoon - reference.nextnew_date.getTime())).toBeLessThan(MINUTE);
      // lune's age is a mean-month approximation (up to ~14 h off the true new moon).
      expect(Math.abs(here.age - lune.phase(new Date(ts)).age)).toBeLessThan(1);
    }
  });

  it('agrees with lunationAt and puts the moment between its next moons', () => {
    for (const ts of samples) {
      const here = lunarPositionAt(ts);
      expect(here.lunation).toEqual(lunationAt(ts));
      expect(here.day).toBe(Math.floor((ts - here.lunation.from) / DAY) + 1);
      expect(here.nextNewMoon).toBe(here.lunation.to + 1);
      expect(here.nextFullMoon).toBeGreaterThan(ts);
      expect(here.nextFullMoon - ts).toBeLessThan(30 * DAY);
      expect(here.fraction).toBeGreaterThanOrEqual(0);
      expect(here.fraction).toBeLessThan(1);
    }
  });

  it('names the phase: new at the new moon, full at the full moon, quarters between', () => {
    const cycle = lunationAt(Date.UTC(2026, 10, 2));
    const at = (ts: number) => lunarPositionAt(ts);
    expect(at(cycle.from).phase).toBe('New Moon');
    expect(at(cycle.from).day).toBe(1);
    const full = at(cycle.from).fullMoon;
    expect(at(full).phase).toBe('Full Moon');
    expect(at(full).fraction).toBeCloseTo(0.5, 9);
    expect(at(full - 1).nextFullMoon).toBe(full);
    expect(at(full + 1).nextFullMoon).toBeGreaterThan(full + 25 * DAY);
    expect(at((cycle.from + full) / 2).phase).toBe('First Quarter');
    expect(at((full + cycle.to) / 2).phase).toBe('Last Quarter');
    expect(at(cycle.to).phase).toBe('New Moon');
  });
});

describe('lunarDayPrompt', () => {
  it('reads the 28-day table, clamped', () => {
    expect(LUNAR_DAY_PROMPTS).toHaveLength(28);
    expect(lunarDayPrompt(1)).toMatch(/^Day 1:/);
    expect(lunarDayPrompt(21)).toMatch(/^Day 21: Full Moon/);
    expect(lunarDayPrompt(30)).toMatch(/^Day 28:/);
    expect(lunarDayPrompt(0)).toMatch(/^Day 1:/);
  });
});
