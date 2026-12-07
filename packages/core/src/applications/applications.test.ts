// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Applications to a holon's forms: the submission's shape, checked against
// the form, and the rule that one is only ever written sealed. Runs on a
// local-only instance from the core factory (no relays), the way the bot
// gets one.
import { describe, expect, it, vi } from 'vitest';
import { generateSecretKey } from 'nostr-tools/pure';
import { createHoloSphere } from '../holosphere/factory.js';
import { isLocked } from '../privacy/audience.js';
import { FORM } from '../forms/testing.js';
import {
  APPLICATIONS_LENS,
  ApplicationsNotSealedError,
  MAX_APPLICATION_BYTES,
  applicationSummary,
  ensureApplicationsSealed,
  parseApplication,
  storeApplication,
} from './index.js';

const H = '-100555';
const NOW = () => new Date('2026-12-07T09:00:00.000Z');

function body(over: Record<string, unknown> = {}) {
  return {
    id: '2026-12-07T08:59:58.123Z-a1b2c3',
    submittedAt: '2026-12-07T08:59:58.123Z',
    source: 'web',
    status: 'submitted',
    email: 'ada@example.org',
    name: 'Ada',
    data: {
      name: 'Ada',
      email: 'ada@example.org',
      org_type: 'company',
      members: '12',
      challenges: ['tools'],
      consent: 'yes',
    },
    ...over,
  };
}

function fresh() {
  return createHoloSphere({ appName: 'applications-test', privateKey: generateSecretKey(), store: { adapter: 'memory' } });
}

function parsed(over: Record<string, unknown> = {}) {
  const r = parseApplication(FORM, body(over), { now: NOW });
  if (!r.ok) throw new Error(r.error);
  return r.record;
}

describe('parseApplication', () => {
  it('keeps the envelope, stamps the form, and drops unknown keys', () => {
    const r = parseApplication(FORM, { ...body(), extra: 1 }, { now: NOW });
    expect(r).toEqual({
      ok: true,
      record: {
        id: '2026-12-07T08:59:58.123Z-a1b2c3',
        form: 'pilot',
        revision: 3,
        submittedAt: '2026-12-07T08:59:58.123Z',
        receivedAt: '2026-12-07T09:00:00.000Z',
        source: 'web',
        status: 'submitted',
        email: 'ada@example.org',
        name: 'Ada',
        data: body().data,
      },
    });
  });

  it.each([
    ['no body', null],
    ['an array', []],
    ['a bad id', body({ id: '../etc' })],
    ['a bad date', body({ submittedAt: 'yesterday' })],
    ['another source', body({ source: 'telegram' })],
    ['another status', body({ status: 'accepted' })],
    ['a bad e-mail', body({ email: 'not-an-email' })],
    ['an empty name', body({ name: '  ' })],
    ['data not an object', body({ data: 'x' })],
  ])('rejects %s with 400', (_label, input) => {
    expect(parseApplication(FORM, input)).toMatchObject({ ok: false, status: 400 });
  });

  it('rejects answers the form refuses, naming the questions', () => {
    const r = parseApplication(FORM, body({ data: { ...body().data, consent: undefined, org_type: 'empire' } }));
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(!r.ok && r.errors?.map((e) => e.id).sort()).toEqual(['consent', 'org_type']);
  });

  it('rejects an oversized body with 413', () => {
    const r = parseApplication(FORM, body({ padding: 'x'.repeat(MAX_APPLICATION_BYTES) }));
    expect(r).toMatchObject({ ok: false, status: 413 });
  });
});

describe('storeApplication', () => {
  it('locks the lens before the first write, so the record is sealed on the wire', async () => {
    const hs = fresh();
    await hs.ready();
    await hs.foundHolon(H);
    const record = parsed();

    expect(await isLocked(hs, { holon: H, lens: APPLICATIONS_LENS })).toBe(false);
    expect(await storeApplication(hs, H, record)).toEqual({ created: true });
    expect(await isLocked(hs, { holon: H, lens: APPLICATIONS_LENS })).toBe(true);

    const wire = hs.store.getEvents(H, APPLICATIONS_LENS, record.id)[0].content;
    expect(wire).not.toContain('ada@example.org');
    expect(await hs.get(H, APPLICATIONS_LENS, record.id)).toMatchObject({ id: record.id, form: 'pilot', email: 'ada@example.org' });
  });

  it('keeps the stored record on a repeated id', async () => {
    const hs = fresh();
    await hs.ready();
    await hs.foundHolon(H);
    const record = parsed();
    await storeApplication(hs, H, record);
    await hs.put(H, APPLICATIONS_LENS, { ...record, status: 'accepted' }); // a steward moved it on
    expect(await storeApplication(hs, H, record)).toEqual({ created: false });
    expect(await hs.get(H, APPLICATIONS_LENS, record.id)).toMatchObject({ status: 'accepted' });
  });

  it('never writes in the clear when the lens cannot be sealed', async () => {
    const hs = fresh();
    await hs.ready();
    await hs.foundHolon(H);
    vi.spyOn(hs.privacy, 'lock').mockResolvedValue({ kid: null, rewritten: 0 } as any);
    const put = vi.spyOn(hs, 'put');
    const record = parsed();
    await expect(storeApplication(hs, H, record)).rejects.toBeInstanceOf(ApplicationsNotSealedError);
    expect(put).not.toHaveBeenCalled();
    expect(hs.store.getEvents(H, APPLICATIONS_LENS, record.id)).toEqual([]);
  });

  it('seals once', async () => {
    const hs = fresh();
    await hs.ready();
    await hs.foundHolon(H);
    await ensureApplicationsSealed(hs, H);
    const lock = vi.spyOn(hs.privacy, 'lock');
    await ensureApplicationsSealed(hs, H);
    expect(lock).not.toHaveBeenCalled();
  });
});

describe('applicationSummary', () => {
  it('reads the answers by section; says who only when the form does not ask', () => {
    const record = parsed();
    const text = applicationSummary(FORM, record);
    expect(text.split('\n')[0]).toBe('📝 New application: Join the pilot');
    expect(text).toContain('Name: Ada');
    expect(text).toContain('Kind: Company');
    expect(text).not.toContain('From:');
    const bare = { ...FORM, sections: FORM.sections.filter((q) => q.id !== 'name' && q.id !== 'email') };
    expect(applicationSummary(bare, record)).toContain('From: Ada <ada@example.org>');
  });
});
