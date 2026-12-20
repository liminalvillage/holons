// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  placeablePeople,
  addRecipient,
  draftChanges,
  draftFromInputs,
  draftToSave,
  draftWithSave,
  previewDraft,
  removeRecipient,
  setKeep,
  setRing,
  setRingCount,
  setSteepness,
  setResourced,
  fitShares,
  joinRing,
  joinRingOf,
  setShare,
  shareChanges,
} from './split-draft.js';

const base = () =>
  draftFromInputs({
    config: { interiorPercent: 20, steepness: 50, nzones: 3 },
    zones: { projA: 1, projB: 2, ghost: 1 },
    people: { '77': 2 },
    federated: ['projA', 'projB', 'projC'],
    persons: ['88'],
    names: { projA: 'Alder', projB: 'Birch', projC: 'Cedar', '77': 'Ada', '88': 'Bo' },
  });

describe('draftFromInputs', () => {
  it('lists who is placed, ring by ring, and who could be', () => {
    const d = base();
    expect(d.recipients.map((r) => [r.name, r.kind, r.ring, r.federated])).toEqual([
      ['Alder', 'holon', 1, true],
      ['ghost', 'holon', 1, false],
      ['Ada', 'person', 2, true],
      ['Birch', 'holon', 2, true],
    ]);
    expect(d.candidates.map((r) => [r.name, r.kind])).toEqual([['Bo', 'person'], ['Cedar', 'holon']]);
    expect(d).toMatchObject({ keep: 20, steepness: 50, nzones: 3, locked: false });
  });

  it('pulls a ring past the last one in, and reads a lock', () => {
    const d = draftFromInputs({ config: { nzones: 2 }, zones: { a: 9 }, federated: ['a'], genesis: { hash: 'h', at: 1 } });
    expect(d.recipients[0].ring).toBe(2);
    expect(d.locked).toBe(true);
  });

  it('a person who is also a federation partner keeps the partner seat', () => {
    const d = draftFromInputs({ config: { nzones: 2 }, people: { p: 1 }, federated: ['p'] });
    expect(d.recipients).toEqual([{ id: 'p', name: 'p', kind: 'holon', ring: 1, federated: true }]);
  });
});

describe('editing', () => {
  it('moves, removes and places', () => {
    let d = setRing(base(), 'projA', 3);
    expect(d.recipients.find((r) => r.id === 'projA')!.ring).toBe(3);
    d = removeRecipient(d, 'projB');
    expect(d.recipients.some((r) => r.id === 'projB')).toBe(false);
    expect(d.candidates.some((r) => r.id === 'projB')).toBe(true);
    d = setRing(d, 'projC', 1);
    expect(d.recipients.find((r) => r.id === 'projC')!.ring).toBe(1);
    expect(d.candidates.some((r) => r.id === 'projC')).toBe(false);
    expect(setRing(d, 'nobody', 1)).toBe(d);
  });

  it('an unlinked holon taken off its ring is gone: it could never be placed again', () => {
    const d = removeRecipient(base(), 'ghost');
    expect([...d.recipients, ...d.candidates].some((r) => r.id === 'ghost')).toBe(false);
  });

  it('adds a party it did not know where most already sit, for an equal share', () => {
    const d = addRecipient(base(), { id: 'new', name: 'Newcomer' });
    expect(d.recipients.find((r) => r.id === 'new')).toEqual({ id: 'new', name: 'Newcomer', kind: 'holon', ring: joinRing(base()), federated: true });
    expect(addRecipient(d, { id: 'new' }, 1).recipients.filter((r) => r.id === 'new')).toHaveLength(1);
    expect(addRecipient(d, { id: ' ' })).toBe(d);
  });

  it('fewer rings pull the outer seats in; the count stays between 1 and 10', () => {
    const d = setRingCount(setRing(base(), 'projA', 3), 1);
    expect(d.nzones).toBe(1);
    expect(d.recipients.every((r) => r.ring === 1)).toBe(true);
    expect(setRingCount(base(), 99).nzones).toBe(10);
    expect(setRingCount(base(), 0).nzones).toBe(1);
  });

  it('a locked draft keeps its keep, and still moves its rings', () => {
    const locked = { ...base(), locked: true };
    expect(setKeep(locked, 80)).toBe(locked);
    expect(setKeep(base(), 180).keep).toBe(100);
    expect(setSteepness(locked, 10).steepness).toBe(10);
  });
});

describe('previewDraft', () => {
  it('pays what allocate pays: keep plus the rings is everything', () => {
    const p = previewDraft(base());
    expect(p.keep).toBe(20);
    expect(p.passed).toBeCloseTo(80, 6);
    expect(p.unplaced).toBeCloseTo(0, 6);
    expect(p.rows.reduce((s, r) => s + r.percentage, 0)).toBeCloseTo(80, 6);
    expect(p.rings.map((r) => [r.ring, r.count])).toEqual([[1, 2], [2, 2], [3, 0]]);
    expect(p.rings.reduce((s, r) => s + r.percentage, 0)).toBeCloseTo(p.passed, 6);
    // Ring 1 outweighs ring 2 at this slope, and seats on one ring are equal.
    const of = (id: string) => p.rows.find((r) => r.id === id)!.percentage;
    expect(of('projA')).toBeCloseTo(of('ghost'), 6);
    expect(of('projA')).toBeGreaterThan(of('projB'));
  });

  it('with nobody placed, the rest has nowhere to go', () => {
    const p = previewDraft(draftFromInputs({ config: { interiorPercent: 30, nzones: 2 }, federated: ['a'] }));
    expect(p).toMatchObject({ keep: 30, passed: 0, unplaced: 70, rows: [] });
    // An empty ring passes nothing on, so the rings never count the rest twice.
    expect(p.rings.every((r) => r.percentage === 0)).toBe(true);
  });

  it('nothing is left unplaced by arithmetic alone: three thirds are everything', () => {
    const p = previewDraft(
      draftFromInputs({ config: { interiorPercent: 0, steepness: 50, nzones: 3 }, zones: { a: 1, b: 1, c: 1 }, federated: ['a', 'b', 'c'] }),
    );
    for (const r of p.rows) expect(r.percentage).toBeCloseTo(100 / 3, 9);
    expect(p.unplaced).toBe(0);
    // Seven on one ring with a keep: still nothing left over.
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const q = previewDraft(
      draftFromInputs({ config: { interiorPercent: 13, steepness: 37, nzones: 4 }, zones: Object.fromEntries(ids.map((id, i) => [id, (i % 4) + 1])), federated: ids }),
    );
    expect(q.unplaced).toBe(0);
  });
});

describe('draftChanges and draftToSave', () => {
  it('reads back every change', () => {
    const before = base();
    let after = setKeep(before, 35);
    after = setRing(after, 'projA', 2);
    after = removeRecipient(after, 'projB');
    after = setRing(after, 'projC', 1);
    after = setSteepness(after, 70);
    expect(draftChanges(before, after)).toEqual([
      { kind: 'keep', from: 20, to: 35 },
      { kind: 'steepness', from: 50, to: 70 },
      { kind: 'added', id: 'projC', name: 'Cedar', ring: 1 },
      { kind: 'moved', id: 'projA', name: 'Alder', from: 1, to: 2 },
      { kind: 'removed', id: 'projB', name: 'Birch', ring: 2 },
    ]);
    expect(draftChanges(before, before)).toEqual([]);
  });

  it('saves holons and people in their own maps', () => {
    expect(draftToSave(base())).toEqual({
      config: { interiorPercent: 20, steepness: 50, nzones: 3, resourced: 0 },
      zones: { projA: 1, ghost: 1, projB: 2 },
      people: { '77': 2 },
    });
  });

  it('a locked draft leaves the keep out of the save', () => {
    expect(draftToSave({ ...base(), locked: true }).config).toEqual({ steepness: 50, nzones: 3, resourced: 0 });
  });
});

describe('setResourced', () => {
  it('turns the resource rule on in the preview, the changes and the save', () => {
    const before = draftFromInputs({
      config: { interiorPercent: 0, steepness: 50, nzones: 1 },
      zones: { a: 1, b: 1 },
      federated: ['a', 'b'],
      resources: { a: 3, b: 1 },
    });
    expect(before.resourced).toBe(0);
    expect(previewDraft(before).rows.map((r) => [r.id, r.percentage])).toEqual([
      ['a', 50],
      ['b', 50],
    ]);
    const after = setResourced(before, 100.4);
    expect(after.resourced).toBe(100);
    expect(previewDraft(after).rows.map((r) => [r.id, r.percentage])).toEqual([
      ['a', 75],
      ['b', 25],
    ]);
    expect(draftChanges(before, after)).toEqual([{ kind: 'resourced', from: 0, to: 100 }]);
    expect(draftToSave(after).config.resourced).toBe(100);
  });
});

describe('draftWithSave', () => {
  it('lays a whole split over a draft: the same split comes back out', () => {
    const edited = setSteepness(setKeep(addRecipient(removeRecipient(setRing(base(), 'projA', 3), 'projB'), { id: 'projC' }, 1), 35), 80);
    const seen = draftWithSave(base(), draftToSave(edited));
    expect(draftToSave(seen)).toEqual(draftToSave(edited));
    expect(seen.candidates.some((r) => r.id === 'projB')).toBe(true);
  });

  it('places a party the draft never knew, and leaves a locked keep alone', () => {
    const locked = { ...base(), locked: true };
    const seen = draftWithSave(locked, { config: { interiorPercent: 90, nzones: 2 }, zones: { newcomer: 1 }, people: {} });
    expect(seen.keep).toBe(20);
    expect(seen.nzones).toBe(2);
    expect(seen.recipients.map((r) => r.id)).toEqual(['newcomer']);
  });
});

describe('placeablePeople', () => {
  it('takes Telegram users and approved applicants, once each, with names', () => {
    const key = 'a'.repeat(64);
    expect(
      placeablePeople({
        users: [{ id: 12, name: 'Ana' }, { id: 'holon_x' }, { id: '12' }],
        applications: [
          { party: key, status: 'approved', name: 'Kai' },
          { party: '99', status: 'pending', name: 'Mo' },
          { party: 'fund:x', status: 'approved' },
        ],
      }),
    ).toEqual({ persons: ['12', key], names: { '12': 'Ana', [key]: 'Kai', '99': 'Mo' } });
  });
});

describe('placeablePeople with members', () => {
  it('offers the keys of the members log, once, and nothing that is not a key', () => {
    const key = 'b'.repeat(64);
    const out = placeablePeople({ users: [{ id: 42, name: 'Ada' }], members: [key.toUpperCase(), key, 'holon_x'] });
    expect(out.persons).toEqual(['42', key]);
  });
});

describe('joinRing', () => {
  it('is the first ring when nobody is placed, and the ring most sit on after that', () => {
    expect(joinRingOf([], 3)).toBe(1);
    expect(joinRingOf([3, 3, 1], 3)).toBe(3);
    // A tie goes to the outer ring — a newcomer does not start on the biggest
    // share; a ring past the count is read as the outermost.
    expect(joinRingOf([1, 2], 3)).toBe(2);
    expect(joinRingOf([1, 2, 3], 5)).toBe(3);
    expect(joinRingOf([9, 9, 1], 3)).toBe(3);
    expect(joinRing(base())).toBe(2);
  });

  it('a newcomer added without a ring gets the same share as those it joins', () => {
    const three = draftFromInputs({ config: { interiorPercent: 0, steepness: 50, nzones: 3 }, zones: { a: 3, b: 3 }, federated: ['a', 'b'] });
    const p = previewDraft(addRecipient(three, { id: 'c' }));
    expect(p.rows.map((r) => Math.round(r.percentage * 10) / 10)).toEqual([33.3, 33.3, 33.3]);
    const empty = draftFromInputs({ config: { interiorPercent: 0, steepness: 50, nzones: 3 } });
    expect(addRecipient(empty, { id: 'first' }).recipients[0].ring).toBe(1);
  });
});

describe('typed shares', () => {
  const trio = () =>
    draftFromInputs({
      config: { interiorPercent: 0, steepness: 50, nzones: 3 },
      zones: { a: 1, b: 1, c: 1 },
      federated: ['a', 'b', 'c'],
      names: { a: 'Alder', b: 'Birch', c: 'Cedar' },
    });
  const shares = (d: ReturnType<typeof trio>) => Object.fromEntries(previewDraft(d).rows.map((r) => [r.id, r.percentage]));

  it('fits the rings and the slope to the shares asked for, as near as rings can say them', () => {
    const d = fitShares(trio(), { a: 50, b: 30, c: 20 });
    const s = shares(d);
    // The nearest split rings can say, however many rings it takes: within half a point here.
    expect(Math.abs(s.a - 50)).toBeLessThan(0.5);
    expect(Math.abs(s.b - 30)).toBeLessThan(0.5);
    expect(Math.abs(s.c - 20)).toBeLessThan(0.5);
    expect(s.a + s.b + s.c).toBeCloseTo(100, 6);
    expect(d.nzones).toBeLessThanOrEqual(10);
    // Halves are exact: that is what a ring out means at an even slope —
    // and of the ways to land that near, the fewest rings say it.
    const half = fitShares(trio(), { a: 2, b: 1, c: 1 });
    const halves = shares(half);
    expect(halves.a).toBeCloseTo(50, 6);
    expect(halves.b).toBeCloseTo(25, 6);
    expect(half.nzones).toBe(3);
    expect(half.recipients.map((r) => r.ring).sort()).toEqual([1, 2, 2]);
  });

  it('equal shares are everyone on one ring; the ring count never shrinks', () => {
    const uneven = fitShares(trio(), { a: 70, b: 20, c: 10 });
    const even = fitShares(uneven, { a: 1, b: 1, c: 1 });
    expect(new Set(even.recipients.map((r) => r.ring)).size).toBe(1);
    expect(even.nzones).toBeGreaterThanOrEqual(uneven.nzones);
    expect(Object.values(shares(even)).every((v) => Math.abs(v - 100 / 3) < 1e-6)).toBe(true);
  });

  it('weighs what is passed on, under what the holon keeps', () => {
    const kept = setKeep(trio(), 40);
    const s = shares(fitShares(kept, { a: 2, b: 1, c: 1 }));
    expect(s.a).toBeCloseTo(30, 6);
    expect(s.b + s.c).toBeCloseTo(30, 6);
  });

  it('setting one share scales the others to fill the rest, and leaves the ones already set', () => {
    let d = setShare(trio(), 'a', 50);
    let s = shares(d);
    expect(s.a).toBeCloseTo(50, 6);
    expect(s.b).toBeCloseTo(25, 6);
    d = setShare(d, 'b', 30, ['a']);
    s = shares(d);
    expect(Math.abs(s.a - 50)).toBeLessThan(1.5);
    expect(Math.abs(s.b - 30)).toBeLessThan(1.5);
    expect(Math.abs(s.c - 20)).toBeLessThan(1.5);
  });

  it('holds typed shares at what was typed, not at where the last fit left them', () => {
    // 50, then 30, then 20, one field after the other: each fit starts from the asking.
    let d = setShare(trio(), 'a', 50);
    d = setShare(d, 'b', 30, { a: 50 });
    d = setShare(d, 'c', 20, { a: 50, b: 30 });
    const s = shares(d);
    expect(Math.abs(s.a - 50)).toBeLessThanOrEqual(1);
    expect(Math.abs(s.b - 30)).toBeLessThanOrEqual(1);
    expect(Math.abs(s.c - 20)).toBeLessThanOrEqual(1);
    // The same as asking for all three at once.
    expect(s).toEqual(shares(fitShares(trio(), { a: 50, b: 30, c: 20 })));
    // Typed shares that cannot all hold: the last one typed is the one kept.
    const over = shares(setShare(setShare(trio(), 'a', 90), 'b', 80, { a: 90 }));
    expect(Math.abs(over.b - 80)).toBeLessThan(1.5);
    expect(over.a).toBeLessThan(20);
  });

  const quad = () =>
    draftFromInputs({
      config: { interiorPercent: 0, steepness: 50, nzones: 3 },
      zones: { a: 1, b: 1, c: 1, d: 1 },
      federated: ['a', 'b', 'c', 'd'],
      names: { a: 'Alder', b: 'Birch', c: 'Cedar', d: 'Dogwood' },
    });

  it('typed shares that add up to everything hold: whoever was not typed is left the least', () => {
    // 50, 25, 25 typed into three of four rows: the fourth gives way, the typed ones do not.
    let d = setShare(quad(), 'b', 50);
    d = setShare(d, 'c', 25, { b: 50 });
    d = setShare(d, 'd', 25, { b: 50, c: 25 });
    const s = shares(d);
    expect(Math.abs(s.b - 50)).toBeLessThan(0.2);
    expect(Math.abs(s.c - 25)).toBeLessThan(0.2);
    expect(Math.abs(s.d - 25)).toBeLessThan(0.2);
    expect(s.a).toBeGreaterThan(0);
    expect(s.a).toBeLessThan(0.5);
  });

  it('a share of nothing is no seat: the recipient is taken off, and what was typed is fitted again', () => {
    const gone = setShare(quad(), 'a', 0);
    expect(gone.recipients.map((r) => r.id)).toEqual(['b', 'c', 'd']);
    expect(Object.values(shares(gone)).every((v) => Math.abs(v - 100 / 3) < 1e-6)).toBe(true);
    // 0 first, then 50 / 25 / 25: exactly what was typed.
    let d = setShare(gone, 'b', 50);
    d = setShare(d, 'c', 25, { b: 50 });
    d = setShare(d, 'd', 25, { b: 50, c: 25 });
    expect(shares(d)).toEqual({ b: 50, c: 25, d: 25 });
    // 50 / 30 / 20 typed, then 0 for the fourth: the three land where typing them alone would.
    let e = setShare(quad(), 'a', 50);
    e = setShare(e, 'b', 30, { a: 50 });
    e = setShare(e, 'c', 20, { a: 50, b: 30 });
    e = setShare(e, 'd', 0, { a: 50, b: 30, c: 20 });
    expect(e.recipients.map((r) => r.id).sort()).toEqual(['a', 'b', 'c']);
    expect(shares(e)).toEqual(shares(fitShares(trio(), { a: 50, b: 30, c: 20 })));
    // Not a number: nothing moves.
    expect(setShare(quad(), 'a', Number.NaN)).toEqual(quad());
  });

  it('lands as near as any rings and slope can: no other way of saying it is closer', () => {
    // Every ring for every row at every slope, the slow way: the least the worst share can be off.
    const nearest = (want: number[]) => {
      const total = want.reduce((s, w) => s + w, 0);
      let best = Infinity;
      const rings = want.map(() => 1);
      const walk = (i: number, steepness: number) => {
        if (i === want.length) {
          const got = rings.map((r) => Math.pow(steepness / 100, r - 1));
          const sum = got.reduce((s, w) => s + w, 0);
          best = Math.min(best, Math.max(...got.map((w, k) => Math.abs(w / sum - want[k] / total))));
          return;
        }
        for (let r = 1; r <= 10; r++) {
          rings[i] = r;
          walk(i + 1, steepness);
        }
      };
      for (let steepness = 1; steepness <= 99; steepness++) walk(0, steepness);
      return best * 100;
    };
    const ids = ['a', 'b', 'c', 'd'];
    // Splits where each row rounded to its own nearest ring is not the nearest split.
    for (const want of [
      [27, 2, 71],
      [1, 26, 73],
      [50, 30, 20],
      [40, 18, 6, 36],
      [26, 9, 1, 64],
      [40, 10, 13, 37],
    ]) {
      const draft = draftFromInputs({
        config: { interiorPercent: 0, steepness: 50, nzones: 3 },
        zones: Object.fromEntries(want.map((_, i) => [ids[i], 1])),
        federated: ids.slice(0, want.length),
      });
      const got = shares(fitShares(draft, Object.fromEntries(want.map((w, i) => [ids[i], w]))));
      const worst = Math.max(...want.map((w, i) => Math.abs(got[ids[i]] - w)));
      // Within a twentieth of a point of it: what reads the same to one decimal, said with fewer rings.
      expect(worst).toBeLessThanOrEqual(nearest(want) + 0.05 + 1e-6);
    }
  });

  it('a share cannot take everything, name a stranger, or move a lone recipient', () => {
    const all = shares(setShare(trio(), 'a', 100));
    expect(all.a).toBeLessThan(100);
    expect(all.b).toBeGreaterThan(0);
    expect(setShare(trio(), 'nobody', 50)).toEqual(trio());
    const lone = draftFromInputs({ config: { interiorPercent: 0, nzones: 3 }, zones: { a: 1 }, federated: ['a'] });
    expect(setShare(lone, 'a', 40)).toBe(lone);
  });
});

describe('shareChanges', () => {
  const pair = () =>
    draftFromInputs({
      config: { interiorPercent: 0, steepness: 50, nzones: 3 },
      zones: { a: 1, b: 1 },
      federated: ['a', 'b'],
      names: { a: 'Alder', b: 'Birch' },
    });

  it('says who joined, who left and whose share moved, in percent', () => {
    const after = removeRecipient(addRecipient(pair(), { id: 'c', name: 'Cedar' }), 'b');
    expect(shareChanges(pair(), after)).toEqual([
      { id: 'c', name: 'Cedar', kind: 'holon', from: null, to: 50 },
      { id: 'b', name: 'Birch', kind: 'holon', from: 50, to: null },
    ]);
    const grown = addRecipient(pair(), { id: 'c', name: 'Cedar' });
    expect(shareChanges(pair(), grown).map((c) => [c.name, c.from && Math.round(c.from), c.to && Math.round(c.to)])).toEqual([
      ['Cedar', null, 33],
      ['Alder', 50, 33],
      ['Birch', 50, 33],
    ]);
  });

  it('reads what stays as a line of its own, and nothing when nothing moved', () => {
    expect(shareChanges(pair(), pair())).toEqual([]);
    const kept = shareChanges(pair(), setKeep(pair(), 20));
    expect(kept.at(-1)).toEqual({ id: '', name: '', kind: 'keep', from: 0, to: 20 });
    // Nobody placed: everything stays, whatever the keep says.
    const emptied = shareChanges(pair(), removeRecipient(removeRecipient(pair(), 'a'), 'b'));
    expect(emptied.at(-1)).toEqual({ id: '', name: '', kind: 'keep', from: 0, to: 100 });
  });
});
