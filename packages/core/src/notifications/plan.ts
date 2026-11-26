// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/notifications — routing: who gets what, on which channel,
// now or in a digest. Pure apart from the injected lookups.

import {
  enabledChannels,
  isMutedNow,
  normalizePreferences,
  URGENT_KINDS,
} from './preferences.js';
import { renderDigest, renderEvent } from './templates.js';
import type {
  Contact,
  Delivery,
  DeliveryPlan,
  DeliveryResult,
  DigestFrequency,
  DigestItem,
  NotificationEvent,
  NotificationPreferences,
  Transport,
} from './types.js';

export interface PlanDeps {
  contact(userId: string): Promise<Contact | null>;
  preferences(userId: string): Promise<NotificationPreferences | null>;
  now?: Date;
}

/** Distinct, non-empty recipients minus the actor. */
export function resolveRecipients(event: NotificationEvent): string[] {
  const actor = event.actor?.id;
  return [...new Set(event.recipients.map(String))].filter(
    (id) => id && id !== actor,
  );
}

/** Turn one event into deliveries, digest-queue items, and skip reasons. */
export async function planDeliveries(
  event: NotificationEvent,
  deps: PlanDeps,
): Promise<DeliveryPlan> {
  const now = deps.now ?? new Date();
  const plan: DeliveryPlan = { deliveries: [], digestQueue: [], skipped: [] };
  const actor = event.actor?.id;
  if (actor && event.recipients.map(String).includes(actor)) {
    plan.skipped.push({ userId: actor, reason: 'actor' });
  }
  const message = renderEvent(event);
  for (const userId of resolveRecipients(event)) {
    const contact = await deps.contact(userId);
    if (!contact) {
      plan.skipped.push({ userId, reason: 'no-contact' });
      continue;
    }
    const prefs = normalizePreferences(userId, await deps.preferences(userId));
    if (isMutedNow(prefs, now)) {
      plan.skipped.push({ userId, reason: 'muted' });
      continue;
    }
    if (prefs.mutedKinds.includes(event.kind)) {
      plan.skipped.push({ userId, reason: 'kind-muted' });
      continue;
    }
    if (prefs.mutedHolons.includes(event.holonId)) {
      plan.skipped.push({ userId, reason: 'holon-muted' });
      continue;
    }
    const reachable = enabledChannels(prefs).filter((c) =>
      c === 'email' ? !!contact.email : !!contact.telegramId,
    );
    if (!reachable.length) {
      plan.skipped.push({ userId, reason: 'no-channel' });
      continue;
    }
    if (prefs.digest !== 'off' && !URGENT_KINDS.includes(event.kind)) {
      plan.digestQueue.push({
        id: `${event.id}:${userId}`,
        userId,
        kind: event.kind,
        holonId: event.holonId,
        holonName: event.holonName,
        title: event.data.title || event.kind,
        url: event.data.url,
        at: event.at,
      });
      continue;
    }
    for (const channel of reachable) {
      plan.deliveries.push({
        userId,
        channel,
        address: (channel === 'email' ? contact.email : contact.telegramId)!,
        message,
        eventId: event.id,
      });
    }
  }
  return plan;
}

/** Is a user's digest due at `now`, given when the last one went out? */
export function digestDue(
  frequency: DigestFrequency,
  lastSentAt: string | undefined,
  now: Date,
): boolean {
  if (frequency === 'off') return false;
  if (!lastSentAt) return true;
  const last = Date.parse(lastSentAt);
  if (Number.isNaN(last)) return true;
  const span = frequency === 'daily' ? 23 * 3600e3 : 6.9 * 24 * 3600e3;
  return now.getTime() - last >= span;
}

/** Build the digest deliveries for one user from their queued items. */
export function planDigest(
  contact: Contact,
  prefs: NotificationPreferences,
  items: DigestItem[],
  now: Date = new Date(),
): Delivery[] {
  if (prefs.digest === 'off' || isMutedNow(prefs, now)) return [];
  const live = items.filter(
    (i) =>
      !prefs.mutedKinds.includes(i.kind) &&
      !prefs.mutedHolons.includes(i.holonId),
  );
  const message = renderDigest(live, prefs.digest);
  if (!message) return [];
  const out: Delivery[] = [];
  for (const channel of enabledChannels(prefs)) {
    const address = channel === 'email' ? contact.email : contact.telegramId;
    if (address) out.push({ userId: contact.userId, channel, address, message });
  }
  return out;
}

/** Send deliveries through injected transports; never throws. */
export async function dispatch(
  deliveries: Delivery[],
  transports: Transport[],
): Promise<DeliveryResult[]> {
  const byChannel = new Map(transports.map((t) => [t.channel, t]));
  const results: DeliveryResult[] = [];
  for (const delivery of deliveries) {
    const t = byChannel.get(delivery.channel);
    if (!t) {
      results.push({
        delivery,
        ok: false,
        error: `no transport for ${delivery.channel}`,
      });
      continue;
    }
    try {
      await t.send(delivery.address, delivery.message);
      results.push({ delivery, ok: true });
    } catch (e) {
      results.push({
        delivery,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return results;
}
