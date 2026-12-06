// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Lunations — the lunar cycle as a period a holon keeps its books by.
 *
 * Holons count in moons, not months: an epoch runs from one new moon to the
 * next. This module is the one place that says when a cycle begins, so the
 * Flows board, the timeline and anything that labels an epoch all agree.
 *
 * The maths is the classic Meeus/`moontool` correction — mean new moon for a
 * synodic index, then the periodic terms that pull it onto the true new moon.
 * A mean-synodic approximation would have been a dozen lines shorter and up
 * to ~14 hours wrong, which is enough to put a claim raised on the night of a
 * new moon in the neighbouring cycle, and enough to disagree visibly with the
 * moons the kiosk timeline already draws.
 *
 * Ported rather than imported deliberately: `lune`, which the UIs use for the
 * same maths, is CommonJS, and core is ESM consumed as `dist` by five
 * different bundlers. It stays a devDependency instead, and `lunation.test.ts`
 * asserts this module agrees with it — the accuracy is pinned to a reference
 * implementation without the interop.
 *
 * Everything is pure and takes explicit timestamps; nothing here reads a clock
 * except through a default argument.
 */

/** Mean length of a lunar cycle, in days. */
export const SYNODIC_MONTH_DAYS = 29.53058868;

/** Julian day number of the Unix epoch. */
const JULIAN_UNIX_EPOCH = 2440587.5;

const MS_PER_DAY = 86400000;

const julianOf = (ms: number): number => ms / MS_PER_DAY + JULIAN_UNIX_EPOCH;
const msOf = (julian: number): number => (julian - JULIAN_UNIX_EPOCH) * MS_PER_DAY;

/** Sine of an angle given in degrees, which is how the terms below are written. */
const dsin = (degrees: number): number => Math.sin((Math.PI / 180) * degrees);

/**
 * The mean new moon for synodic index `k`, as a Julian day.
 *
 * `k` counts synodic months from 1900; it is not the cycle's name, only the
 * handle the series is indexed by.
 */
function meanNewMoon(k: number): number {
  const t = k / 1236.85;
  return (
    2415020.75933 +
    SYNODIC_MONTH_DAYS * k +
    (0.0001178 - 0.000000155 * t) * t * t +
    0.00033 * dsin(166.56 + (132.87 - 0.009173 * t) * t)
  );
}

/**
 * The true new moon for synodic index `k`, in ms.
 *
 * The mean time, corrected by the sun's and moon's anomalies and the moon's
 * argument of latitude. These are the new/full-moon coefficients; the quarters
 * use a different set, which nothing here needs.
 */
function trueNewMoon(k: number): number {
  const t = k / 1236.85;
  // Sun's mean anomaly, moon's mean anomaly, moon's argument of latitude.
  const m = 359.2242 + 29.10535608 * k - (0.0000333 - 0.00000347 * t) * t * t;
  const mprime = 306.0253 + 385.81691806 * k + (0.0107306 + 0.00001236 * t) * t * t;
  const f = 21.2964 + 390.67050646 * k - (0.0016528 - 0.00000239 * t) * t * t;

  const corrected =
    meanNewMoon(k) +
    (0.1734 - 0.000393 * t) * dsin(m) +
    0.0021 * dsin(2 * m) -
    0.4068 * dsin(mprime) +
    0.0161 * dsin(2 * mprime) -
    0.0004 * dsin(3 * mprime) +
    0.0104 * dsin(2 * f) -
    0.0051 * dsin(m + mprime) -
    0.0074 * dsin(m - mprime) +
    0.0004 * dsin(2 * f + m) -
    0.0004 * dsin(2 * f - m) -
    0.0006 * dsin(2 * f + mprime) +
    0.001 * dsin(2 * f - mprime) +
    0.0005 * dsin(m + 2 * mprime);

  return msOf(corrected);
}

/**
 * The synodic index whose cycle contains `ts`.
 *
 * The seed is the usual 12.3685 cycles a year, which lands within a cycle or
 * two; the walk then steps onto the one that actually contains the moment.
 * Bounded so that a nonsense clock cannot spin here forever.
 */
function indexContaining(ts: number): number {
  const date = new Date(ts);
  let k = Math.floor(12.3685 * (date.getUTCFullYear() + date.getUTCMonth() / 12 - 1900));
  for (let guard = 0; guard < 64; guard++) {
    if (ts < trueNewMoon(k)) {
      k--;
      continue;
    }
    if (ts >= trueNewMoon(k + 1)) {
      k++;
      continue;
    }
    break;
  }
  return k;
}

/**
 * The cycle's number, on the base and synodic constants the community has
 * always counted by (the Telegram bot's `/lunation`), so one cycle carries
 * one name across surfaces: the cycle opened by the new moon whose synodic
 * quotient from the base is N is called N − 1199 — Lunation 84 opened on
 * 10 October 2026.
 *
 * Taken at the new-moon instant itself and rounded: at the boundary the
 * quotient is an integer, and rounding is the only reading that does not
 * wobble with floating point. (The bot ceils the quotient of the CURRENT
 * instant, which mid-cycle is the same number; an earlier port here
 * subtracted 1200 and named every cycle one short.)
 */
function numberOf(newMoonMs: number): number {
  const BASE_JULIAN = 2423436.40347;
  const BASE_SYNODIC = 29.530588861;
  return Math.round((julianOf(newMoonMs) - BASE_JULIAN) / BASE_SYNODIC) - 1199;
}

/** One lunar cycle: when it opens, when it closes, and what it is called. */
export interface Lunation {
  /** The cycle's number. Consecutive cycles differ by one. */
  index: number;
  /** The new moon that opens it, in ms. Inclusive. */
  from: number;
  /** The last millisecond before the next new moon. Inclusive. */
  to: number;
}

/**
 * The lunar cycle containing `ts`.
 *
 * Cycles tile time without gaps or overlaps: the next one is
 * `lunationAt(cycle.to + 1)` and the previous `lunationAt(cycle.from - 1)`,
 * which is why there is no separate "shift" helper.
 */
export function lunationAt(ts: number = Date.now()): Lunation {
  const k = indexContaining(ts);
  const from = trueNewMoon(k);
  return { index: numberOf(from), from, to: trueNewMoon(k + 1) - 1 };
}

/** The full moon of synodic index `k`: the same correction, half a cycle on. */
const trueFullMoon = (k: number): number => trueNewMoon(k + 0.5);

/** The eight names of the moon's phase, waxing from new to new. */
export const LUNAR_PHASE_NAMES = [
  'New Moon',
  'Waxing Crescent',
  'First Quarter',
  'Waxing Gibbous',
  'Full Moon',
  'Waning Gibbous',
  'Last Quarter',
  'Waning Crescent',
] as const;

export type LunarPhaseName = (typeof LUNAR_PHASE_NAMES)[number];

/** Where a moment sits in its lunar cycle. */
export interface LunarPosition {
  /** The cycle containing the moment (its number, new moon, end). */
  lunation: Lunation;
  /** Days since the cycle's new moon (decimal; the bot's `/age`). */
  age: number;
  /** Day of the cycle, 1-based (the new moon's day is day 1). */
  day: number;
  /**
   * Position through the cycle, 0 → 1: 0 at the new moon, exactly 0.5 at
   * this cycle's true full moon, approaching 1 at the next new moon.
   */
  fraction: number;
  /** Phase name, by eighths of the cycle centred on new, quarters and full. */
  phase: LunarPhaseName;
  /** This cycle's full moon, in ms. */
  fullMoon: number;
  /** The next new moon after the moment (opens the next cycle), in ms. */
  nextNewMoon: number;
  /** The next full moon after the moment, in ms (this cycle's, or the next's). */
  nextFullMoon: number;
}

/**
 * The moon at `ts`: cycle number, age and day, phase name and the next new
 * and full moons — what the Telegram bot's `/lunation`, `/age`, `/phase`,
 * `/newmoon` and `/fullmoon` answer, from this module's maths alone.
 */
export function lunarPositionAt(ts: number = Date.now()): LunarPosition {
  const k = indexContaining(ts);
  const from = trueNewMoon(k);
  const next = trueNewMoon(k + 1);
  const fullMoon = trueFullMoon(k);
  const lunation: Lunation = { index: numberOf(from), from, to: next - 1 };
  const age = (ts - from) / MS_PER_DAY;
  const fraction =
    ts < fullMoon
      ? (0.5 * (ts - from)) / (fullMoon - from)
      : 0.5 + (0.5 * (ts - fullMoon)) / (next - fullMoon);
  const phase = LUNAR_PHASE_NAMES[Math.floor(fraction * 8 + 0.5) % 8];
  return {
    lunation,
    age,
    day: Math.floor(age) + 1,
    fraction,
    phase,
    fullMoon,
    nextNewMoon: next,
    nextFullMoon: ts < fullMoon ? fullMoon : trueFullMoon(k + 1),
  };
}

/**
 * A suggested team activity for each day of the cycle, the table the Telegram
 * bot's `/prompt` reads (packages/telegram-ui/src/Lunation.js, by Maija
 * Grudule's moon_bot). 28 entries; days 29–30 of a long cycle repeat the last.
 */
export const LUNAR_DAY_PROMPTS: readonly string[] = [
  'Day 1: Group Dreaming Session: Share your dreams and aspirations in a circle, encouraging openness and understanding.',
  'Day 2: Emotional Mapping: Individually draw out a map of emotions associated with your dreams, then discuss as a team.',
  'Day 3: Dream Visioning Workshop: Create a collaborative vision board for your shared dream.',
  'Day 4: Impact Theater: Enact short plays on how achieving your dream will positively impact your lives and the community.',
  'Day 5: Fear Combat Workshop: Discuss common fears and obstacles, then brainstorm solutions together.',
  'Day 6: Resource Circle: Identify team skills, knowledge, and external resources you can call upon to support your dream.',
  'Day 7: New Moon Meditation: Conduct a group meditation session to visualize your dream coming to life.',
  'Day 8: Action Planning Workshop: As a team, break down your dream into actionable steps and tasks.',
  'Day 9: Flowchart Challenge: In groups, create flowcharts of task sequences and discuss their effectiveness.',
  'Day 10: Resource Rally: Organize a game where teams compete to gather resources for the tasks.',
  'Day 11: Risk Management Forum: Discuss potential risks and collaboratively plan for contingencies.',
  'Day 12: Task Trading: Negotiate and delegate tasks, allowing team members to take on roles that best utilize their skills.',
  'Day 13: Plan Exhibition: Present your final plan to the rest of the team for a comprehensive review.',
  'Day 14: Moonlight Celebration: Host a team gathering under the First Quarter Moon to celebrate your planning achievements.',
  'Day 15: Step-By-Step Relay: In a relay race style, start executing the first steps of your plan.',
  "Day 16: Progress Puzzle: Compile each day's progress into a team 'puzzle' that visually represents your journey.",
  'Day 17: Checkpoint Chats: Set aside time for team discussions about daily progress.',
  'Day 18: Wellness Workshop: Hold a yoga or mindfulness session to ensure the team is feeling good about the work.',
  'Day 19: Revision Roundtable: Review the plan and make necessary adjustments together.',
  'Day 20: Energy Exchange: Mix up the tasks among the team members to maintain energy levels.',
  'Day 21: Full Moon Reflection: Share progress updates in a circle under the Full Moon.',
  'Day 22: Success Showcase: Exhibit your accomplishments as a team to appreciate the efforts of everyone.',
  'Day 23: Victory Party: Host a party to celebrate your achievements, big and small.',
  'Day 24: Story Circles: Share personal experiences and learnings in a storytelling circle.',
  'Day 25: Inspiration Interviews: Pair up and interview each other about your experiences and inspirations.',
  'Day 26: Idea Improvement Workshop: Host a workshop where you collectively brainstorm on how to enhance your strategy for the next cycle.',
  'Day 27: Relaxation Retreat: Have a team day out or a rest day to rejuvenate before the next cycle begins.',
  "Day 28: Gratitude Gathering: Assemble and express your gratitude for each other and for the journey you've completed under the Last Quarter Moon.",
];

/** The suggested activity for a 1-based day of the cycle (clamped to the table). */
export function lunarDayPrompt(day: number): string {
  const i = Math.min(Math.max(Math.floor(day), 1), LUNAR_DAY_PROMPTS.length) - 1;
  return LUNAR_DAY_PROMPTS[i];
}
