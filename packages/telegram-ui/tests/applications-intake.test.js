// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect, vi } from 'vitest';
import { generateSecretKey } from 'nostr-tools';
import { createHoloSphere } from '@holons/core/holosphere';
import { isLocked } from '@holons/core/privacy';
import {
  applicationsHandler,
  applicationMessage,
  bearerMatches,
  builtinForm,
  channelFor,
  formDefinitionHandler,
} from '../src/ApplicationsIntake.js';

const H = '-100321';
const TOKEN = 's3cret-token';
const LV = '-1003864542239';
const PILOT = '-1003841848650';

// The test holon has the forms the bot ships for Liminal Village and holons.io.
const builtin = (holon, form) =>
  holon === H
    ? form === 'apply'
      ? builtinForm(LV, 'apply')
      : form === 'pilot'
        ? builtinForm(PILOT, 'pilot')
        : null
    : builtinForm(holon, form);

const envelope = {
  submittedAt: '2026-10-22T10:11:12.345Z',
  source: 'web',
  status: 'submitted',
};

/** A Liminal Village application, as liminalvillage.com/apply sends it. */
const apply = (over = {}) => ({
  ...envelope,
  id: '2026-10-22T10:11:12.345Z-a1b2c3',
  email: 'ada@example.com',
  name: 'Ada',
  data: {
    name: 'Ada',
    email: 'ada@example.com',
    location: 'Lisbon',
    age_range: '30-40',
    role: ['pollinator'],
    intention: 'To learn',
    community_experience: 'None yet',
    wellbeing: 'knee surgery last spring',
    visit: 'visit',
    arrival: '2026-11-01',
    departure: '2026-11-29',
    transportation: ['train', 'other'],
    transportation_other: 'Sailing boat',
    drivers_license: 'no',
    tasks: ['tech'],
    contribution_preference: 'volunteering',
    capacity: '10h',
    website: 'https://ada.example.com',
    watched: 'Yes, during the application',
  },
  ...over,
});

/** A holons.io/pilot application. */
const pilot = (data = {}) => ({
  ...envelope,
  id: '2026-12-05T10:11:12.345Z-d4e5f6',
  email: 'ada@example.org',
  name: 'Ada Rossi',
  data: {
    name: 'Ada Rossi',
    email: 'ada@example.org',
    organization: 'Orto Comune',
    org_type: 'cooperative',
    members: '34',
    teams: '4',
    challenges: ['expenses', 'other'],
    challenges_other: 'Room bookings',
    plan: 'onprem',
    hosting: 'own-cloud',
    consent: 'yes',
    ...data,
  },
});

const silent = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const auth = { authorization: `Bearer ${TOKEN}` };

async function founded() {
  const hs = createHoloSphere({
    appName: 'intake-test',
    privateKey: generateSecretKey(),
    store: { adapter: 'memory' },
  });
  await hs.ready();
  await hs.foundHolon(H);
  return hs;
}

/** Call a handler like Express would; resolve with { status, body }. */
async function call(handler, { params, headers = auth, json } = {}) {
  let status = 200;
  let sent;
  const res = {
    status(s) {
      status = s;
      return res;
    },
    json(b) {
      sent = b;
      return res;
    },
  };
  await handler({ params, headers, body: json }, res);
  return { status, body: sent };
}

const handler = (over = {}) =>
  applicationsHandler({
    getDb: () => ({}),
    env: { APPLICATIONS_TOKEN: TOKEN, APPLICATIONS_HOLON: H },
    log: silent,
    builtin,
    ...over,
  });

describe('every holon has its forms, at the bot', () => {
  it('ships Liminal Village’s apply and holons.io’s pilot under their holons', () => {
    expect(builtinForm(LV, 'apply')?.id).toBe('apply');
    expect(builtinForm(PILOT, 'pilot')?.id).toBe('pilot');
    expect(builtinForm(LV, 'pilot')).toBeNull();
    expect(builtinForm('../x', 'apply')).toBeNull();
  });

  it('reports to the channel the form names, and only there', () => {
    expect(channelFor(builtinForm(PILOT, 'pilot'))).toBe(PILOT);
    // Liminal Village's website tells its stewards itself.
    expect(channelFor(builtinForm(LV, 'apply'))).toBeNull();
    expect(
      channelFor({
        metadata: { adminNotification: { enabled: false, channel: '-1' } },
      })
    ).toBeNull();
  });
});

describe('POST /applications[/:holon/:form]', () => {
  it('compares the bearer token exactly', () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(bearerMatches(TOKEN, TOKEN)).toBe(false);
    expect(bearerMatches(`Bearer ${TOKEN}`, '')).toBe(false);
  });

  it('refuses everything while APPLICATIONS_TOKEN is unset', async () => {
    const getDb = vi.fn();
    const h = handler({ getDb, env: {} });
    expect((await call(h, { json: apply() })).status).toBe(503);
    expect(getDb).not.toHaveBeenCalled();
  });

  it('refuses a wrong or missing token', async () => {
    const getDb = vi.fn();
    const h = handler({ getDb });
    expect((await call(h, { headers: {}, json: apply() })).status).toBe(401);
    expect(
      (
        await call(h, {
          headers: { authorization: 'Bearer nope' },
          json: apply(),
        })
      ).status
    ).toBe(401);
    expect(getDb).not.toHaveBeenCalled();
  });

  it('refuses a malformed or oversized body, and forms the holon does not have', async () => {
    const h = handler();
    expect((await call(h, { json: apply({ email: 'x' }) })).status).toBe(400);
    expect(
      (
        await call(h, {
          headers: { ...auth, 'content-length': String(65 * 1024) },
        })
      ).status
    ).toBe(413);
    expect(
      (await call(h, { params: { holon: H, form: 'nope' }, json: pilot() }))
        .status
    ).toBe(404);
    expect(
      (
        await call(h, {
          params: { holon: '../x', form: 'pilot' },
          json: pilot(),
        })
      ).status
    ).toBe(404);
  });

  it('checks answers against the form', async () => {
    const hs = await founded();
    const h = handler({ getDb: () => hs });
    const res = await call(h, {
      params: { holon: H, form: 'pilot' },
      json: pilot({ plan: 'castle' }),
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('data.plan');
  });

  it('stores a bare POST /applications as the holon’s apply, sealed, once', async () => {
    const hs = await founded();
    const h = handler({ getDb: () => hs });
    const first = await call(h, { json: { ...apply(), x: 1 } });
    expect(first).toEqual({
      status: 200,
      body: {
        ok: true,
        holon: H,
        lens: 'applications',
        form: 'apply',
        id: apply().id,
        notified: false,
      },
    });
    expect(await isLocked(hs, { holon: H, lens: 'applications' })).toBe(true);
    const wire = hs.store.getEvents(H, 'applications', apply().id);
    expect(wire).toHaveLength(1);
    expect(wire[0].content).not.toContain('ada@example.com');
    expect(wire[0].content).not.toContain('knee');
    const stored = await hs.get(H, 'applications', apply().id);
    expect(stored).toMatchObject({
      source: 'web',
      form: 'apply',
      email: 'ada@example.com',
      data: {
        transportation: ['train', 'other'],
        watched: 'Yes, during the application',
      },
    });
    expect(stored).not.toHaveProperty('x');

    const again = await call(h, { json: apply() });
    expect(again.status).toBe(200);
    expect(hs.store.getEvents(H, 'applications', apply().id)).toHaveLength(1);
  });

  it('stores a form application sealed with its form, and tells the form’s channel once', async () => {
    const hs = await founded();
    const notify = vi.fn().mockResolvedValue({});
    const h = handler({ getDb: () => hs, notify });
    const params = { holon: H, form: 'pilot' };
    const first = await call(h, { params, json: pilot() });
    expect(first.body).toMatchObject({
      ok: true,
      form: 'pilot',
      notified: true,
    });
    expect(
      hs.store.getEvents(H, 'applications', pilot().id)[0].content
    ).not.toContain('ada@example.org');
    expect(await hs.get(H, 'applications', pilot().id)).toMatchObject({
      form: 'pilot',
      revision: 1,
      data: { org_type: 'cooperative', challenges_other: 'Room bookings' },
    });
    expect(notify).toHaveBeenCalledTimes(1);
    const [chat, text] = notify.mock.calls[0];
    expect(chat).toBe(PILOT);
    expect(text.startsWith('📝 New application: Holons - Join the pilot')).toBe(
      true
    );
    expect(text).toContain('Organization: Orto Comune');
    expect(text).toContain(
      'What slows them down: Tracking shared expenses, Other: Room bookings'
    );

    expect((await call(h, { params, json: pilot() })).body.notified).toBe(
      false
    );
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("uses the holon's own published form over the shipped one", async () => {
    const hs = await founded();
    const shipped = builtinForm(PILOT, 'pilot');
    await hs.put(H, 'forms', {
      ...shipped,
      id: 'pilot',
      revision: 2,
      sections: shipped.sections.filter(f => f.id !== 'consent'),
    });
    const h = handler({ getDb: () => hs });
    const res = await call(h, {
      params: { holon: H, form: 'pilot' },
      json: pilot({ consent: undefined }),
    });
    expect(res.status).toBe(200);
    expect(await hs.get(H, 'applications', pilot().id)).toMatchObject({
      revision: 2,
    });
  });

  it('answers 503 and writes nothing when the lens cannot be sealed', async () => {
    const hs = await founded();
    vi.spyOn(hs.privacy, 'lock').mockResolvedValue({ kid: null, rewritten: 0 });
    const put = vi.spyOn(hs, 'put');
    const h = handler({ getDb: () => hs });
    expect((await call(h, { json: apply() })).status).toBe(503);
    expect(put).not.toHaveBeenCalled();
    expect(silent.error).toHaveBeenCalled();
  });

  it('writes the channel message from the form', () => {
    const text = applicationMessage(builtinForm(PILOT, 'pilot'), pilot());
    expect(text.split('\n')[0]).toBe(
      '📝 New application: Holons - Join the pilot'
    );
  });
});

describe('GET /forms/:holon/:form', () => {
  it('serves any holon’s form without who gets notified', async () => {
    const h = formDefinitionHandler({
      getDb: () => null,
      env: {},
      log: silent,
    });
    const res = await call(h, { params: { holon: PILOT, form: 'pilot' } });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('pilot');
    expect(res.body.sections.length).toBeGreaterThan(10);
    expect(res.body.metadata).not.toHaveProperty('adminNotification');
    expect(
      (await call(h, { params: { holon: PILOT, form: 'apply' } })).status
    ).toBe(404);
  });
});
