// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

// The forms/applications HTTP wiring, with the real pilot form the website
// (holons.io/pilot) renders and posts to.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = vi.hoisted(() => ({
  calls: [],
  result: { created: true },
  error: null,
}));
vi.mock('@holons/core/applications', async importOriginal => {
  const real = await importOriginal();
  return {
    ...real,
    storeApplication: vi.fn(async (db, holon, record) => {
      store.calls.push({ holon, record });
      if (store.error) throw store.error;
      return store.result;
    }),
  };
});

const { ApplicationsNotSealedError } =
  await import('@holons/core/applications');
const { applicationsHandler, bearerMatches, formHandler, loadForm } =
  await import('../src/ApplicationsIntake.js');

const HOLON = '-1003841848650';
const TOKEN = 'secret-token';
const db = { get: vi.fn(async () => null) };

function res() {
  const r = { statusCode: 200, body: undefined, headers: {} };
  r.status = c => ((r.statusCode = c), r);
  r.json = b => ((r.body = b), r);
  r.setHeader = (k, v) => (r.headers[k] = v);
  return r;
}

const pilot = (over = {}) => ({
  id: '2026-12-07T08:59:58.123Z-a1b2c3',
  submittedAt: '2026-12-07T08:59:58.123Z',
  source: 'web',
  status: 'submitted',
  email: 'ada@example.org',
  name: 'Ada',
  data: {
    name: 'Ada',
    email: 'ada@example.org',
    organization: 'Meridian Works',
    org_type: 'company',
    members: '12',
    challenges: ['tools', 'other'],
    challenges_other: 'Suppliers',
    plan: 'hosted',
    consent: 'yes',
  },
  ...over,
});

const post = (body, { auth = `Bearer ${TOKEN}`, form = 'pilot' } = {}) => ({
  params: { holon: HOLON, form },
  headers: { authorization: auth },
  body,
});

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

beforeEach(() => {
  store.calls = [];
  store.result = { created: true };
  store.error = null;
});

describe('bearerMatches', () => {
  it('matches only the configured token', () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches('Bearer nope', TOKEN)).toBe(false);
    expect(bearerMatches(`Bearer ${TOKEN}`, '')).toBe(false);
    expect(bearerMatches(undefined, TOKEN)).toBe(false);
  });
});

describe('the pilot form', () => {
  it('ships with the bot and parses', async () => {
    const form = await loadForm(null, HOLON, 'pilot');
    expect(form?.id).toBe('pilot');
    expect(form.metadata.adminNotification.enabled).toBe(true);
  });

  it('refuses ids that could leave the forms folder', async () => {
    expect(await loadForm(null, '..', 'pilot')).toBeNull();
    expect(await loadForm(null, HOLON, '../pilot')).toBeNull();
  });

  it('GET /forms serves it without who is notified', async () => {
    const r = res();
    await formHandler({ getDb: () => db })(
      { params: { holon: HOLON, form: 'pilot' } },
      r
    );
    expect(r.statusCode).toBe(200);
    expect(r.body.sections.length).toBeGreaterThan(10);
    expect(r.body.metadata).not.toHaveProperty('adminNotification');
  });

  it('GET /forms answers 404 for a form the holon does not have', async () => {
    const r = res();
    await formHandler({ getDb: () => db })(
      { params: { holon: HOLON, form: 'residency' } },
      r
    );
    expect(r.statusCode).toBe(404);
  });
});

describe('POST /applications/:holon/:form', () => {
  const telegram = { sendMessage: vi.fn(async () => ({})) };
  const handler = (env = { APPLICATIONS_TOKEN: TOKEN }) =>
    applicationsHandler({ getDb: () => db, telegram, env, log });

  beforeEach(() => telegram.sendMessage.mockClear());

  it('stores a valid application sealed and tells the team once', async () => {
    const r = res();
    await handler()(post(pilot()), r);
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatchObject({
      ok: true,
      holon: HOLON,
      form: 'pilot',
      lens: 'applications',
      created: true,
      notified: 1,
    });
    expect(store.calls[0].record).toMatchObject({
      form: 'pilot',
      data: { challenges: ['tools', 'other'], challenges_other: 'Suppliers' },
    });
    const [chat, text] = telegram.sendMessage.mock.calls[0];
    expect(chat).toBe('235114395');
    expect(text).toContain('Organization: Meridian Works');
    expect(text).toContain('Other: Suppliers');
  });

  it('does not tell the team again about a repeated id', async () => {
    store.result = { created: false };
    const r = res();
    await handler()(post(pilot()), r);
    expect(r.body).toMatchObject({ ok: true, created: false, notified: 0 });
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('refuses without the token, and everything when none is set', async () => {
    const r1 = res();
    await handler()(post(pilot(), { auth: 'Bearer wrong' }), r1);
    expect(r1.statusCode).toBe(401);
    const r2 = res();
    await handler({})(post(pilot()), r2);
    expect(r2.statusCode).toBe(503);
    expect(store.calls).toEqual([]);
  });

  it('answers 404 for an unknown form and 400 for answers it refuses', async () => {
    const r1 = res();
    await handler()(post(pilot(), { form: 'residency' }), r1);
    expect(r1.statusCode).toBe(404);
    const r2 = res();
    await handler()(
      post(pilot({ data: { ...pilot().data, plan: 'premium' } })),
      r2
    );
    expect(r2.statusCode).toBe(400);
    expect(r2.body.errors.map(e => e.id)).toEqual(['plan']);
    expect(store.calls).toEqual([]);
  });

  it('answers 503, not a clear write, when the lens cannot be sealed', async () => {
    store.error = new ApplicationsNotSealedError(HOLON, 'no key');
    const r = res();
    await handler()(post(pilot()), r);
    expect(r.statusCode).toBe(503);
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('still answers ok when Telegram fails', async () => {
    telegram.sendMessage.mockRejectedValueOnce(new Error('403 bot blocked'));
    const r = res();
    await handler()(post(pilot()), r);
    expect(r.body).toMatchObject({ ok: true, created: true, notified: 0 });
  });
});
