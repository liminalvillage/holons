// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import {
  decideShiftRsvp,
  findShiftOccurrence,
  myShiftsRange,
  readShiftSchedule,
  shiftDirectory,
  shiftRange,
  shiftRelaysFromEnv,
  shiftRsvpConfirmation,
  shiftsOf,
  summarizeShift,
} from './schedule.js';
import type { ShiftOccurrence, ShiftRsvp } from './types.js';
import type { IdentityAttestation } from './attestation.js';

const COORD = 'c'.repeat(64);
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const A2 = 'd'.repeat(64);
const NOW = Date.UTC(2026, 11, 6, 12) / 1000; // 2026-12-06 12:00 UTC

function occ(date: string, code: string, start: number, capacity?: number, holon = 'h1'): ShiftOccurrence {
  const dTag = `shift-${holon}-${date}-${code}`;
  return {
    dTag,
    address: `31923:${COORD}:${dTag}`,
    pubkey: COORD,
    groupId: holon,
    date,
    code,
    title: code.toUpperCase(),
    start,
    end: start + 3 * 3600,
    ...(capacity !== undefined ? { capacity } : {}),
    content: '',
    createdAt: 1,
    id: `ev-${code}`,
  };
}

function rsvp(o: ShiftOccurrence, pubkey: string, status: 'accepted' | 'declined', createdAt: number): ShiftRsvp {
  return { pubkey, address: o.address, dTag: o.dTag.replace(/^shift/, 'rsvp'), status, createdAt, id: `${pubkey.slice(0, 4)}-${createdAt}` };
}

describe('shiftRange', () => {
  it('reads today, tomorrow, week (the default) and a date', () => {
    const day = Date.UTC(2026, 11, 6) / 1000;
    expect(shiftRange('today', NOW)).toEqual({ since: day - 43200, until: day + 86400 * 1.5 });
    expect(shiftRange('Tomorrow', NOW)).toEqual({ since: day + 43200, until: day + 86400 * 2.5 });
    expect(shiftRange('', NOW)).toEqual({ since: NOW - 3600, until: day + 7 * 86400 });
    expect(shiftRange(undefined, NOW)).toEqual(shiftRange('week', NOW));
    const d = Date.UTC(2026, 11, 24) / 1000;
    expect(shiftRange('2026-12-24', NOW)).toEqual({ since: d - 43200, until: d + 86400 * 1.5, dateOnly: '2026-12-24' });
  });

  it('refuses anything else', () => {
    expect(shiftRange('next month', NOW)).toBeNull();
    expect(shiftRange('24/12/2026', NOW)).toBeNull();
  });

  it('my shifts covers two weeks ahead', () => {
    expect(myShiftsRange(NOW)).toEqual({ since: NOW - 3600, until: NOW + 14 * 86400 });
  });
});

describe('readShiftSchedule', () => {
  it('windows the lens by start, drops requests and reads the global directory', async () => {
    const lens: Record<string, unknown[]> = {
      'h1/shifts': [
        { id: '2026-12-06-mc', groupId: 'h1', dTag: 'shift-h1-2026-12-06-mc', code: 'mc', date: '2026-12-06', title: 'MC', start: NOW + 3600, end: NOW + 7200, capacity: 2, description: '', address: `31923:${COORD}:shift-h1-2026-12-06-mc`, coordinator: COORD, createdAt: 1, eventId: 'e1' },
        { id: '2027-01-30-mc', groupId: 'h1', dTag: 'shift-h1-2027-01-30-mc', code: 'mc', date: '2027-01-30', title: 'MC', start: NOW + 60 * 86400, end: NOW + 60 * 86400 + 3600, description: '', address: `31923:${COORD}:shift-h1-2027-01-30-mc`, coordinator: COORD, createdAt: 1, eventId: 'e2' },
      ],
      'h1/shifts_rsvp': [
        { id: 'x|a', occurrence: '2026-12-06-mc', dTag: 'rsvp-h1-2026-12-06-mc', pubkey: A, status: 'accepted', address: `31923:${COORD}:shift-h1-2026-12-06-mc`, createdAt: 5, eventId: 'r1' },
        { id: 'x|b', occurrence: '2026-12-06-mc', dTag: 'rsvp-h1-2026-12-06-mc-x', pubkey: B, status: 'accepted', address: `31923:${COORD}:shift-h1-2026-12-06-mc`, createdAt: 6, request: true, eventId: 'r2' },
      ],
    };
    const db = {
      getAll: async (holon: string, l: string) => lens[`${holon}/${l}`] ?? [],
      getAllGlobal: async () => [{ id: 'p|telegram:1', provider: COORD, identifier: 'telegram:1', platform: 'telegram', platformId: '1', pubkeys: [A], name: 'Ada', createdAt: 1, eventId: 'att' }],
    };
    const s = await readShiftSchedule(db, 'h1', shiftRange('week', NOW)!);
    expect(s.occurrences.map((o) => o.dTag)).toEqual(['shift-h1-2026-12-06-mc']);
    expect(s.rsvps.map((r) => r.pubkey)).toEqual([A]);
    expect(s.attestations[0]).toMatchObject({ identifier: 'telegram:1', id: 'att' });
    expect((await readShiftSchedule(db, 'h1')).occurrences).toHaveLength(2);
  });

  it('degrades a failing lens to empty', async () => {
    const db = { getAll: async () => { throw new Error('down'); } };
    expect(await readShiftSchedule(db, 'h1')).toEqual({ occurrences: [], rsvps: [], attestations: [] });
  });
});

describe('shiftDirectory', () => {
  const att: IdentityAttestation = { provider: COORD, identifier: 'telegram:9', platform: 'telegram', platformId: '9', pubkeys: [A, A2], name: 'Attested Ada', createdAt: 1, id: 'x' };

  it('names chat members by their pubkey id, Telegram ids via pubkeyOf, then attestations', async () => {
    const dir = await shiftDirectory({
      users: [{ id: B, first_name: 'Bea' }, { id: '42', first_name: 'Tom', last_name: 'Smith' }],
      pubkeyOf: (id) => (id === '42' ? 'e'.repeat(64) : null),
      attestations: [att],
      coordinatorPubkey: COORD,
    });
    expect(dir.names.get(B)).toBe('Bea');
    expect(dir.names.get('e'.repeat(64))).toBe('Tom S.');
    expect(dir.names.get(A)).toBe('Attested Ada');
    expect(dir.identity.get(A)).toBe('telegram:9');
    expect(dir.identity.get(A2)).toBe('telegram:9');
    // An unattested chat member is no one's sibling: they stay themselves.
    expect(dir.identity.get(B)).toBeUndefined();
  });

  it('lets the users lens win over an attestation name', async () => {
    const dir = await shiftDirectory({ users: [{ id: A, first_name: 'Ada' }], attestations: [att] });
    expect(dir.names.get(A)).toBe('Ada');
  });
});

describe('findShiftOccurrence', () => {
  const o = occ('2026-12-07', 'mc', NOW + 86400);
  it('finds by d tag or lens id, only in its own holon', () => {
    expect(findShiftOccurrence([o], 'h1', o.dTag)).toBe(o);
    expect(findShiftOccurrence([o], 'h1', '2026-12-07-mc')).toBe(o);
    expect(findShiftOccurrence([o], 'h2', o.dTag)).toBeNull();
    expect(findShiftOccurrence([o], 'h2', '2026-12-07-mc')).toBeNull();
    expect(findShiftOccurrence([o], 'h1', 'rsvp-h1-2026-12-07-mc')).toBeNull();
    expect(findShiftOccurrence([o], 'h1', '')).toBeNull();
  });
});

describe('decideShiftRsvp', () => {
  const o = occ('2026-12-07', 'mc', NOW + 86400, 1);

  it('lets a member take a free shift, then refuses a second take', () => {
    expect(decideShiftRsvp(o, A, 'accepted', [])).toEqual({ ok: true });
    const on = [rsvp(o, A, 'accepted', 10)];
    expect(decideShiftRsvp(o, A, 'accepted', on)).toMatchObject({ ok: false, reason: 'already-on', message: 'You are already on this shift.' });
  });

  it('refuses a full shift', () => {
    expect(decideShiftRsvp(o, B, 'accepted', [rsvp(o, A, 'accepted', 10)])).toMatchObject({ ok: false, reason: 'full', message: 'This shift is already full.' });
  });

  it('drops only when on, handing back the previous signup', () => {
    expect(decideShiftRsvp(o, A, 'declined', [])).toMatchObject({ ok: false, reason: 'not-on', message: 'You are not on this shift.' });
    const prev = rsvp(o, A, 'accepted', 10);
    expect(decideShiftRsvp(o, A, 'declined', [prev])).toEqual({ ok: true, previous: prev });
  });

  it('judges the person across linked keys', () => {
    const identity = new Map([[A, 'telegram:9'], [A2, 'telegram:9']]);
    const viaSibling = [rsvp(o, A2, 'accepted', 10)];
    expect(decideShiftRsvp(o, A, 'accepted', viaSibling, identity)).toMatchObject({ reason: 'already-on' });
    expect(decideShiftRsvp(o, A, 'declined', viaSibling, identity)).toMatchObject({ ok: true });
  });

  it('confirms in Telegram\'s words', () => {
    expect(shiftRsvpConfirmation('accepted', o)).toBe("You're on MC 2026-12-07");
    expect(shiftRsvpConfirmation('declined', o)).toBe('Dropped MC 2026-12-07');
  });
});

describe('summarizeShift / shiftsOf', () => {
  it('lists who is on, whether it is full and whether it is the viewer\'s', () => {
    const o = occ('2026-12-07', 'mc', NOW + 86400, 2);
    const p = occ('2026-12-07', 'lp', NOW + 90000);
    const rsvps = [rsvp(o, A, 'accepted', 10), rsvp(o, B, 'accepted', 11), rsvp(o, B, 'declined', 12), rsvp(p, B, 'accepted', 10)];
    const names = new Map([[A, 'Ada']]);
    const s = summarizeShift(o, rsvps, { names }, A);
    expect(s).toMatchObject({ id: o.dTag, capacity: 2, full: false, mine: true, enrolled: [{ pubkey: A, name: 'Ada' }] });
    expect(summarizeShift(o, rsvps, { names }, B).mine).toBe(false);
    expect(summarizeShift(o, rsvps, {}, null).mine).toBe(false);
    expect(shiftsOf([o, p], B, rsvps).map((x) => x.code)).toEqual(['lp']);
  });
});

describe('shiftRelaysFromEnv', () => {
  it('prefers SHIFTS_RELAYS, then HOLOSPHERE_RELAYS, then the default', () => {
    expect(shiftRelaysFromEnv({ SHIFTS_RELAYS: 'wss://a, wss://b', HOLOSPHERE_RELAYS: 'wss://c' })).toEqual(['wss://a', 'wss://b']);
    expect(shiftRelaysFromEnv({ HOLOSPHERE_RELAYS: 'wss://c' })).toEqual(['wss://c']);
    expect(shiftRelaysFromEnv({})).toEqual(['wss://relay.holons.io']);
  });
});
