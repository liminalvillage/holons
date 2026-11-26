// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import {
  COMMUNITY_SESSION_POLICY,
  BUSINESS_SESSION_POLICY,
  createMemoryRevocationStore,
  checkSession,
  sessionAuthTime,
  sessionExpiry,
  newSessionId,
} from './session.js';

const T = 1_800_000_000;

describe('checkSession', () => {
  it('accepts a pre-revocation token (no jti/sv/auth_time) under the community policy', async () => {
    const store = createMemoryRevocationStore({ now: () => T });
    const v = await checkSession(
      { sub: 'telegram:1', iat: T - 100, exp: T + 100 },
      { store, policy: COMMUNITY_SESSION_POLICY, now: T },
    );
    expect(v).toEqual({ ok: true });
  });

  it('rejects expired, subjectless and denylisted tokens', async () => {
    const store = createMemoryRevocationStore({ now: () => T });
    const policy = COMMUNITY_SESSION_POLICY;
    expect(await checkSession({ sub: 'a', exp: T }, { store, policy, now: T })).toEqual({ ok: false, reason: 'expired' });
    expect(await checkSession({ exp: T + 1 }, { store, policy, now: T })).toEqual({ ok: false, reason: 'no-subject' });
    await store.revoke('j1', T + 100);
    expect(await checkSession({ sub: 'a', jti: 'j1', exp: T + 50 }, { store, policy, now: T })).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(await checkSession({ sub: 'a', jti: 'j2', exp: T + 50 }, { store, policy, now: T })).toEqual({ ok: true });
  });

  it('logs a subject out everywhere by bumping its version', async () => {
    const store = createMemoryRevocationStore({ now: () => T });
    const policy = COMMUNITY_SESSION_POLICY;
    const old = { sub: 'email:a@b.co', sv: 0, exp: T + 100 };
    expect((await checkSession(old, { store, policy, now: T })).ok).toBe(true);
    expect(await store.bumpSubjectVersion('email:a@b.co')).toBe(1);
    expect(await checkSession(old, { store, policy, now: T })).toEqual({ ok: false, reason: 'signed-out-everywhere' });
    expect((await checkSession({ ...old, sv: 1 }, { store, policy, now: T })).ok).toBe(true);
    // other subjects untouched
    expect((await checkSession({ sub: 'email:c@d.co', exp: T + 1 }, { store, policy, now: T })).ok).toBe(true);
  });

  it('caps total age under an absolute policy, even for renewed tokens', async () => {
    const store = createMemoryRevocationStore({ now: () => T });
    const policy = BUSINESS_SESSION_POLICY;
    const claims = { sub: 'a', iat: T - 10, auth_time: T - policy.absoluteTtlS, exp: T + 100 };
    expect(await checkSession(claims, { store, policy, now: T })).toEqual({ ok: false, reason: 'too-old' });
    expect((await checkSession({ ...claims, auth_time: T - 60 }, { store, policy, now: T })).ok).toBe(true);
  });
});

describe('sessionExpiry / sessionAuthTime', () => {
  it('slides by idle TTL, clipped by the absolute cap', () => {
    expect(sessionExpiry(COMMUNITY_SESSION_POLICY, T - 1e9, T)).toBe(T + COMMUNITY_SESSION_POLICY.idleTtlS);
    const p = { idleTtlS: 3600, absoluteTtlS: 7200 };
    expect(sessionExpiry(p, T, T)).toBe(T + 3600);
    expect(sessionExpiry(p, T - 7000, T)).toBe(T + 200);
  });

  it('falls back auth_time → iat → now', () => {
    expect(sessionAuthTime({ auth_time: 5, iat: 9 }, T)).toBe(5);
    expect(sessionAuthTime({ iat: 9 }, T)).toBe(9);
    expect(sessionAuthTime({}, T)).toBe(T);
  });
});

describe('createMemoryRevocationStore', () => {
  it('consumes a nonce exactly once until it expires', async () => {
    let now = T;
    const store = createMemoryRevocationStore({ now: () => now });
    expect(await store.consume('n', T + 10)).toBe(true);
    expect(await store.consume('n', T + 10)).toBe(false);
    now = T + 11;
    expect(await store.consume('n', T + 20)).toBe(true);
  });

  it('snapshots (pruned) through onChange and restores from it', async () => {
    let now = T;
    const snaps: unknown[] = [];
    const store = createMemoryRevocationStore({ now: () => now, onChange: (s) => snaps.push(s) });
    await store.revoke('old', T + 1);
    await store.revoke('live', T + 100);
    await store.bumpSubjectVersion('s');
    now = T + 2;
    const snap = store.snapshot();
    expect(snap).toEqual({ versions: { s: 1 }, denied: { live: T + 100 } });
    expect(snaps.length).toBe(3);
    const again = createMemoryRevocationStore({ initial: snap, now: () => now });
    expect(await again.isRevoked('live')).toBe(true);
    expect(await again.subjectVersion('s')).toBe(1);
  });

  it('mints distinct 128-bit session ids', () => {
    const a = newSessionId();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newSessionId()).not.toBe(a);
  });
});
