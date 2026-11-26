// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { createRateLimiter, createRouteLimiter } from './ratelimit.js';

describe('createRateLimiter', () => {
  it('allows up to max then blocks, per key, and resets after the window', () => {
    let t = 0;
    const l = createRateLimiter({ windowMs: 1000, max: 2, now: () => t });
    expect(l.check('a').ok).toBe(true);
    expect(l.check('a').remaining).toBe(0);
    const blocked = l.check('a');
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterS).toBe(1);
    expect(l.check('b').ok).toBe(true);
    t = 1000;
    expect(l.check('a').ok).toBe(true);
  });
});

describe('createRouteLimiter', () => {
  it('matches by path prefix and ignores uncovered paths', () => {
    const l = createRouteLimiter([{ prefix: '/api/auth', windowMs: 1000, max: 1 }], () => 0);
    expect(l.check('/api/auth/key', 'ip')!.ok).toBe(true);
    expect(l.check('/api/auth/session', 'ip')!.ok).toBe(false);
    expect(l.check('/api/authx', 'ip')).toBeNull();
    expect(l.check('/other', 'ip')).toBeNull();
  });
});
