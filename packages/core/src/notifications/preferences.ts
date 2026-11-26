// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/notifications — preference rules (pure).

import {
  CHANNELS,
  EVENT_KINDS,
  type Channel,
  type DigestFrequency,
  type EventKind,
  type NotificationPreferences,
} from './types.js';

/** Kinds that always go out immediately, even when a digest is enabled. */
export const URGENT_KINDS: readonly EventKind[] = ['invite', 'due_soon'];

export function defaultPreferences(userId: string): NotificationPreferences {
  return {
    userId,
    version: 1,
    channels: { email: true, telegram: true },
    digest: 'off',
    mutedKinds: [],
    mutedHolons: [],
  };
}

const DIGESTS: readonly DigestFrequency[] = ['off', 'daily', 'weekly'];

/** Coerce untrusted/legacy input into a valid preference record. */
export function normalizePreferences(
  userId: string,
  raw: unknown,
): NotificationPreferences {
  const base = defaultPreferences(userId);
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const ch = (r.channels ?? {}) as Record<string, unknown>;
  const channels = { ...base.channels };
  for (const c of CHANNELS) {
    if (typeof ch[c] === 'boolean') channels[c] = ch[c] as boolean;
  }
  const digest = DIGESTS.includes(r.digest as DigestFrequency)
    ? (r.digest as DigestFrequency)
    : base.digest;
  const mutedKinds = Array.isArray(r.mutedKinds)
    ? (r.mutedKinds.filter((k) =>
        EVENT_KINDS.includes(k as EventKind),
      ) as EventKind[])
    : [];
  const mutedHolons = Array.isArray(r.mutedHolons)
    ? r.mutedHolons.map(String)
    : [];
  const out: NotificationPreferences = {
    userId,
    version: 1,
    channels,
    digest,
    mutedKinds: [...new Set(mutedKinds)],
    mutedHolons: [...new Set(mutedHolons)],
  };
  if (isValidEmail(r.email)) out.email = r.email.trim().toLowerCase();
  if (
    typeof r.mutedUntil === 'string' &&
    !Number.isNaN(Date.parse(r.mutedUntil))
  ) {
    out.mutedUntil = r.mutedUntil;
  }
  return out;
}

/** Pragmatic address check: one @, no spaces, a dot in the domain. */
export function isValidEmail(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length <= 254 &&
    /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(v)
  );
}

export function isMutedNow(prefs: NotificationPreferences, now: Date): boolean {
  return !!prefs.mutedUntil && Date.parse(prefs.mutedUntil) > now.getTime();
}

/** Channels the user has enabled, in a stable order. */
export function enabledChannels(prefs: NotificationPreferences): Channel[] {
  return CHANNELS.filter((c) => prefs.channels[c]);
}
