// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { DAY_MS, autoFoundDecision, foundedSince, parseInviteMode, shouldAcceptInvite } from './index.js';

describe('automatic founding', () => {
  it('is refused when switched off (the default)', () => {
    expect(autoFoundDecision({ policy: { enabled: false }, adminIds: ['1'], foundedLastDay: 0 })).toEqual({ ok: false, refused: 'disabled' });
  });

  it('with an allowlist, needs one allowlisted group admin', () => {
    const policy = { enabled: true, allowlist: new Set(['393330000001']) };
    expect(autoFoundDecision({ policy, adminIds: ['111@lid', '393330000001'], foundedLastDay: 0 })).toEqual({ ok: true });
    expect(autoFoundDecision({ policy, adminIds: ['222@lid'], foundedLastDay: 0 })).toEqual({ ok: false, refused: 'not-allowlisted' });
  });

  it('an empty allowlist means anyone', () => {
    expect(autoFoundDecision({ policy: { enabled: true, allowlist: new Set() }, adminIds: [], foundedLastDay: 0 }).ok).toBe(true);
  });

  it('caps founding per rolling day (default 5; 0 = no cap)', () => {
    expect(autoFoundDecision({ policy: { enabled: true }, adminIds: [], foundedLastDay: 5 })).toEqual({ ok: false, refused: 'rate-limited' });
    expect(autoFoundDecision({ policy: { enabled: true, perDay: 2 }, adminIds: [], foundedLastDay: 1 }).ok).toBe(true);
    expect(autoFoundDecision({ policy: { enabled: true, perDay: 0 }, adminIds: [], foundedLastDay: 99 }).ok).toBe(true);
  });

  it('counts only holons founded in the last day', () => {
    const now = 10 * DAY_MS;
    const bindings = [
      { mode: 'created', boundAt: now - 1000 },
      { mode: 'created', boundAt: now - DAY_MS - 1 },
      { mode: 'linked', boundAt: now - 1000 },
    ];
    expect(foundedSince(bindings, now)).toBe(1);
  });
});

describe('group invitations', () => {
  it('parses the setting, defaulting to admins only', () => {
    expect(parseInviteMode(undefined)).toBe('admins');
    expect(parseInviteMode('true')).toBe('all');
    expect(parseInviteMode('all')).toBe('all');
    expect(parseInviteMode('false')).toBe('off');
    expect(parseInviteMode('admins')).toBe('admins');
  });

  it('accepts by default only from operators', () => {
    expect(shouldAcceptInvite({ mode: 'admins', inviterIsOperator: true, operatorIsGroupAdmin: false })).toBe(true);
    expect(shouldAcceptInvite({ mode: 'admins', inviterIsOperator: false, operatorIsGroupAdmin: true })).toBe(true);
    expect(shouldAcceptInvite({ mode: 'admins', inviterIsOperator: false, operatorIsGroupAdmin: false })).toBe(false);
    expect(shouldAcceptInvite({ mode: 'all', inviterIsOperator: false, operatorIsGroupAdmin: false })).toBe(true);
    expect(shouldAcceptInvite({ mode: 'off', inviterIsOperator: true, operatorIsGroupAdmin: true })).toBe(false);
  });
});
