// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/notifications — Holosphere persistence.
//
// Preferences and the digest queue live in the user's own (personal) holon,
// keyed by user id, so they follow the person across organisations.

import { defaultPreferences, normalizePreferences } from './preferences.js';
import type {
  DigestItem,
  NotificationDB,
  NotificationPreferences,
} from './types.js';

export const PREFERENCES_LENS = 'notification_prefs';
export const QUEUE_LENS = 'notification_queue';

export async function loadPreferences(
  db: NotificationDB,
  userId: string,
): Promise<NotificationPreferences> {
  const raw = await db.get(userId, PREFERENCES_LENS, userId);
  return raw ? normalizePreferences(userId, raw) : defaultPreferences(userId);
}

/** Validate then persist. Returns what was actually stored. */
export async function savePreferences(
  db: NotificationDB,
  userId: string,
  input: unknown,
): Promise<NotificationPreferences> {
  const prefs = normalizePreferences(userId, input);
  await db.put(userId, PREFERENCES_LENS, { id: userId, ...prefs });
  return prefs;
}

export async function queueDigestItems(
  db: NotificationDB,
  items: DigestItem[],
): Promise<void> {
  for (const item of items) await db.put(item.userId, QUEUE_LENS, item);
}

export async function listDigestItems(
  db: NotificationDB,
  userId: string,
): Promise<DigestItem[]> {
  return ((await db.getAll(userId, QUEUE_LENS)) ?? []).filter(
    Boolean,
  ) as DigestItem[];
}

/** Remove items after the digest went out. */
export async function clearDigestItems(
  db: NotificationDB,
  items: DigestItem[],
): Promise<void> {
  for (const item of items) await db.delete(item.userId, QUEUE_LENS, item.id);
}
