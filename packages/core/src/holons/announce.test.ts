// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import { JOIN_ANNOUNCE_LOOKBACK_S, joinAnnouncement } from './announce.js';

const NOW = 1_800_000_000;
const req = { eventId: 'e2', at: NOW - 60 };

describe('joinAnnouncement', () => {
  it('announces a fresh request once', () => {
    expect(joinAnnouncement(req, { nowSec: NOW })).toBe('announce');
    expect(joinAnnouncement(req, { nowSec: NOW, announcedAsked: req.at })).toBe('known');
    expect(joinAnnouncement(req, { nowSec: NOW, announcedAsked: req.at + 5 })).toBe('known');
  });

  it('re-announces a newer request from the same key', () => {
    expect(joinAnnouncement(req, { nowSec: NOW, announcedAsked: req.at - 3600 })).toBe('announce');
  });

  it('does not raise a request older than the lookback on first sight', () => {
    expect(joinAnnouncement({ eventId: 'o', at: NOW - JOIN_ANNOUNCE_LOOKBACK_S - 1 }, { nowSec: NOW })).toBe('stale');
  });

  it('respects the holon answer and the one-day pause after it', () => {
    const declined = { status: 'declined' as const, eventId: 'e2', asked: req.at, at: NOW - 10 };
    expect(joinAnnouncement(req, { nowSec: NOW, record: declined })).toBe('answered');
    const older = { status: 'declined' as const, eventId: 'e1', asked: req.at - 100, at: NOW - 10 };
    expect(joinAnnouncement(req, { nowSec: NOW, record: older })).toBe('limited');
    expect(joinAnnouncement(req, { nowSec: NOW, record: { ...older, at: NOW - 2 * 86_400 } })).toBe('announce');
    const pending = { status: 'pending' as const, eventId: 'e2', asked: req.at, at: NOW - 10 };
    expect(joinAnnouncement(req, { nowSec: NOW, record: pending })).toBe('announce');
  });
});
