// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// shift_list / shift_mine / shift_take / shift_drop over a fake holosphere
// and a fake relay pool — no network. The signup must be signed by the
// calling member's key, never the instance key.
import { signerFromSecretKey } from '@holons/core/holosphere';
import { describe, expect, it, vi } from 'vitest';
import type { ZodTypeAny } from 'zod';

// Run against core's sources: the package export points at dist/, which a
// test must not need rebuilt.
vi.mock('@holons/core/shifts', () => import('../../../core/src/shifts/index.js'));
vi.mock('@holons/core/holosphere', () => import('../../../core/src/holosphere/index.js'));

const { registerShiftsTools } = await import('./shifts.js');
const { createShiftRelayClient } = await import('../../../core/src/shifts/index.js');
const { signerFromSecretKey } = await import('../../../core/src/holosphere/index.js');
import type { ToolDeps } from './index.js';

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;

function capture() {
  const tools = new Map<string, Handler>();
  const server = {
    registerTool: (name: string, _def: { inputSchema: Record<string, ZodTypeAny> }, handler: Handler) => {
      tools.set(name, handler);
    },
  };
  return { server: server as never, tools };
}

const BOT = signerFromSecretKey('1'.repeat(64));
const ADA = signerFromSecretKey('2'.repeat(64));
const BEA = signerFromSecretKey('3'.repeat(64));
const COORD = 'c'.repeat(64);
const HOLON = 'holon_abc';
const NOW = Math.floor(Date.now() / 1000);
const tomorrow = new Date((NOW + 86400) * 1000).toISOString().slice(0, 10);

function shiftRecord(code: string, capacity?: number) {
  const dTag = `shift-${HOLON}-${tomorrow}-${code}`;
  return {
    id: `${tomorrow}-${code}`,
    groupId: HOLON,
    dTag,
    code,
    date: tomorrow,
    title: code === 'mc' ? 'Morning Cleaning' : 'Lunch Preparation',
    start: NOW + 86400,
    end: NOW + 86400 + 3 * 3600,
    ...(capacity !== undefined ? { capacity } : {}),
    description: '',
    address: `31923:${COORD}:${dTag}`,
    coordinator: COORD,
    createdAt: 1,
    eventId: `ev-${code}`,
  };
}

function rsvpRecord(code: string, pubkey: string, status: 'accepted' | 'declined', createdAt: number, extra: Record<string, unknown> = {}) {
  const occ = shiftRecord(code);
  return {
    id: `${occ.id}|${pubkey}`,
    occurrence: occ.id,
    dTag: `rsvp-${HOLON}-${tomorrow}-${code}`,
    pubkey,
    status,
    address: occ.address,
    createdAt,
    eventId: `r-${pubkey.slice(0, 6)}-${createdAt}`,
    ...extra,
  };
}

function setup(opts: { rsvps?: unknown[]; actor?: typeof ADA | null; signer?: typeof ADA | null; relayFails?: boolean } = {}) {
  const lenses: Record<string, unknown[]> = {
    [`${HOLON}/shifts`]: [shiftRecord('mc', 1), shiftRecord('lp')],
    [`${HOLON}/shifts_rsvp`]: opts.rsvps ?? [],
    [`${HOLON}/users`]: [{ id: ADA.pubkey, first_name: 'Ada' }, { id: BEA.pubkey, first_name: 'Bea' }],
  };
  const puts: Array<{ holon: string; lens: string; value: any }> = [];
  const deletes: Array<{ holon: string; lens: string; key: string }> = [];
  const hs = {
    getAll: async (holon: string, lens: string) => lenses[`${holon}/${lens}`] ?? [],
    getAllGlobal: async () => [],
    get: async () => null,
    put: async (holon: string, lens: string, value: any) => {
      puts.push({ holon, lens, value });
      return true;
    },
    delete: async (holon: string, lens: string, key: string) => {
      deletes.push({ holon, lens, key });
      return true;
    },
  };
  const published: any[] = [];
  const pool = {
    querySync: async () => [],
    publish: (_relays: string[], event: any) => {
      published.push(event);
      return [opts.relayFails ? Promise.reject(new Error('blocked')) : Promise.resolve('ok')];
    },
  };
  const client = createShiftRelayClient({ relays: ['wss://fake'], pool, coordinatorPubkey: COORD });
  const actor = opts.actor === undefined ? ADA : opts.actor;
  const signer = opts.signer === undefined ? actor : opts.signer;
  const deps: ToolDeps = {
    getHoloSphere: async () => hs,
    resolveActor: () => {
      if (!actor) throw new Error('no acting member');
      return { id: actor.pubkey, first_name: 'Ada' };
    },
    getSigner: () => signerFromSecretKey('1'.repeat(64)),
    getActorSigner: () => signer,
  };
  const { server, tools } = capture();
  registerShiftsTools(server, deps, { client, env: { SHIFTS_COORDINATOR_PUBKEY: COORD } });
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await tools.get(name)!(args);
    return { isError: r.isError === true, body: JSON.parse(r.content[0].text) };
  };
  return { call, published, puts, deletes };
}

const MC = `shift-${HOLON}-${tomorrow}-mc`;

describe('shift_list', () => {
  it('lists the week with names, capacity and whether the caller is on', async () => {
    const { call } = setup({ rsvps: [rsvpRecord('mc', ADA.pubkey, 'accepted', 10), rsvpRecord('lp', BEA.pubkey, 'accepted', 10, { request: true })] });
    const { isError, body } = await call('shift_list', { holon: HOLON });
    expect(isError).toBe(false);
    // Same start: ordered by code.
    expect(body.shifts.map((s: any) => s.code)).toEqual(['lp', 'mc']);
    const [lp, mc] = body.shifts;
    expect(mc).toMatchObject({ id: MC, capacity: 1, signedUp: '1/1', full: true, mine: true, enrolled: [{ pubkey: ADA.pubkey, name: 'Ada' }] });
    expect(mc.time).toMatch(/^\d{2}:\d{2}–\d{2}:\d{2}$/);
    // A request on someone's behalf is not a seat.
    expect(lp).toMatchObject({ enrolled: [], full: false, mine: false });
  });

  it('refuses a range it does not know', async () => {
    const { call } = setup();
    expect((await call('shift_list', { holon: HOLON, range: 'soon' })).isError).toBe(true);
  });
});

describe('shift_mine', () => {
  it('lists only the caller\'s signups', async () => {
    const { call } = setup({ rsvps: [rsvpRecord('lp', ADA.pubkey, 'accepted', 10), rsvpRecord('mc', BEA.pubkey, 'accepted', 10)] });
    const { body } = await call('shift_mine', { holon: HOLON });
    expect(body.shifts.map((s: any) => s.code)).toEqual(['lp']);
  });
});

describe('shift_take / shift_drop', () => {
  it('takes a shift with a kind-31925 signed by the MEMBER key, and records the commitment', async () => {
    const { call, published, puts } = setup();
    const { isError, body } = await call('shift_take', { holon: HOLON, shiftId: MC });
    expect(isError).toBe(false);
    expect(body.message).toBe(`You're on Morning Cleaning ${tomorrow}`);
    expect(body.shift).toMatchObject({ mine: true, full: true });
    expect(published).toHaveLength(1);
    expect(published[0].kind).toBe(31925);
    expect(published[0].pubkey).toBe(ADA.pubkey);
    expect(published[0].pubkey).not.toBe(BOT.pubkey);
    expect(published[0].tags).toContainEqual(['status', 'accepted']);
    expect(published[0].tags).toContainEqual(['a', `31923:${COORD}:${MC}`]);
    // No on-behalf-of / changed-by: the member signed it themselves.
    expect(published[0].tags.some((t: string[]) => t[0] === 'p')).toBe(false);
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ holon: HOLON, lens: 'rea_events' });
    expect(puts[0].value.eventType).toBe('shift:accepted');
    expect(puts[0].value.provider.id).toBe(ADA.pubkey);
  });

  it('accepts the lens id too', async () => {
    const { call, published } = setup();
    expect((await call('shift_take', { holon: HOLON, shiftId: `${tomorrow}-lp` })).isError).toBe(false);
    expect(published).toHaveLength(1);
  });

  it('drops a shift the member is on, out-timestamping the signup, and retracts the commitment', async () => {
    const at = NOW + 1000;
    const { call, published, deletes } = setup({ rsvps: [rsvpRecord('mc', ADA.pubkey, 'accepted', at)] });
    const { isError, body } = await call('shift_drop', { holon: HOLON, shiftId: MC });
    expect(isError).toBe(false);
    expect(body.message).toBe(`Dropped Morning Cleaning ${tomorrow}`);
    expect(published[0].tags).toContainEqual(['status', 'declined']);
    expect(published[0].created_at).toBe(at + 1);
    expect(deletes).toEqual([{ holon: HOLON, lens: 'rea_events', key: expect.any(String) }]);
  });

  it('refuses a full shift without publishing', async () => {
    const { call, published } = setup({ actor: BEA, rsvps: [rsvpRecord('mc', ADA.pubkey, 'accepted', 10)] });
    const { isError, body } = await call('shift_take', { holon: HOLON, shiftId: MC });
    expect(isError).toBe(true);
    expect(body).toMatchObject({ error: 'This shift is already full.', reason: 'full' });
    expect(published).toHaveLength(0);
  });

  it('refuses a drop when the member is not enrolled, and a second take', async () => {
    const { call, published } = setup({ rsvps: [rsvpRecord('lp', ADA.pubkey, 'accepted', 10)] });
    expect((await call('shift_drop', { holon: HOLON, shiftId: MC })).body).toMatchObject({ error: 'You are not on this shift.', reason: 'not-on' });
    expect((await call('shift_take', { holon: HOLON, shiftId: `${tomorrow}-lp` })).body).toMatchObject({ reason: 'already-on' });
    expect(published).toHaveLength(0);
  });

  it('refuses without a member signer, or with one for a different key — never signs as the bot', async () => {
    const none = setup({ signer: null });
    expect((await none.call('shift_take', { holon: HOLON, shiftId: MC })).body.reason).toBe('no-signer');
    const other = setup({ signer: BOT });
    expect((await other.call('shift_take', { holon: HOLON, shiftId: MC })).body.reason).toBe('no-signer');
    expect([...none.published, ...other.published]).toHaveLength(0);
  });

  it('refuses a shift of another holon and an unpublished one', async () => {
    const { call } = setup();
    expect((await call('shift_take', { holon: HOLON, shiftId: `shift-other-${tomorrow}-mc` })).body.reason).toBe('unknown');
    expect((await call('shift_take', { holon: HOLON, shiftId: `shift-${HOLON}-${tomorrow}-dc` })).body.reason).toBe('not-published');
  });

  it('reports a relay rejection and writes no ledger entry', async () => {
    const { call, puts } = setup({ relayFails: true });
    const { isError, body } = await call('shift_take', { holon: HOLON, shiftId: MC });
    expect(isError).toBe(true);
    expect(body.error).toMatch(/Relay rejected the signup: blocked/);
    expect(puts).toHaveLength(0);
  });
});
