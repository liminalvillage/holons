// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/notifications — type definitions.
//
// Pure domain: event -> recipients -> per-user preferences -> rendered
// messages. Transports (SMTP, Telegram, console) are injected by the UI /
// server layer; nothing here touches the network.

export type NotificationKind =
  | 'invite'
  | 'task_assigned'
  | 'due_soon'
  | 'mention'
  | 'digest';

/** Kinds an event can carry (a digest is only ever synthesised). */
export type EventKind = Exclude<NotificationKind, 'digest'>;

export type Channel = 'email' | 'telegram';

export type DigestFrequency = 'off' | 'daily' | 'weekly';

export const EVENT_KINDS: readonly EventKind[] = [
  'invite',
  'task_assigned',
  'due_soon',
  'mention',
];
export const CHANNELS: readonly Channel[] = ['email', 'telegram'];

/** Something happened that some people may want to hear about. */
export interface NotificationEvent {
  id: string;
  kind: EventKind;
  holonId: string;
  holonName?: string;
  /** Who caused it. Never notified about their own action. */
  actor?: { id: string; name?: string };
  /** User ids to notify. */
  recipients: string[];
  data: {
    title?: string;
    /** Deep link into the app. */
    url?: string;
    /** ISO due date for due_soon / task_assigned. */
    due?: string;
    /** Short quote for mentions. */
    excerpt?: string;
    /** Role offered in an invite. */
    role?: string;
  };
  /** ISO timestamp. */
  at: string;
}

/** Per-user notification preferences (persisted per user). */
export interface NotificationPreferences {
  userId: string;
  version: 1;
  /** The user's own email address (self-declared contact detail). */
  email?: string;
  channels: Record<Channel, boolean>;
  digest: DigestFrequency;
  mutedKinds: EventKind[];
  mutedHolons: string[];
  /** ISO instant; everything is suppressed (not queued) until then. */
  mutedUntil?: string;
}

/** Where to reach a user. Supplied by the host (profile / session). */
export interface Contact {
  userId: string;
  name?: string;
  email?: string;
  telegramId?: string;
}

export interface RenderedMessage {
  kind: NotificationKind;
  subject: string;
  text: string;
  html: string;
  url?: string;
}

export interface Delivery {
  userId: string;
  channel: Channel;
  /** Email address or Telegram chat id. */
  address: string;
  message: RenderedMessage;
  eventId?: string;
}

/** An event held back for a user's next digest. */
export interface DigestItem {
  id: string;
  userId: string;
  kind: EventKind;
  holonId: string;
  holonName?: string;
  title: string;
  url?: string;
  at: string;
}

export interface SkippedDelivery {
  userId: string;
  reason:
    | 'actor'
    | 'muted'
    | 'kind-muted'
    | 'holon-muted'
    | 'no-channel'
    | 'no-contact';
}

export interface DeliveryPlan {
  deliveries: Delivery[];
  digestQueue: DigestItem[];
  skipped: SkippedDelivery[];
}

/** Injected sending surface for one channel. */
export interface Transport {
  channel: Channel;
  send(address: string, message: RenderedMessage): Promise<void>;
}

export interface DeliveryResult {
  delivery: Delivery;
  ok: boolean;
  error?: string;
}

/** Holosphere-shaped storage surface used by persistence helpers. */
export interface NotificationDB {
  get(holon: string, lens: string, key: string): Promise<unknown>;
  put(holon: string, lens: string, data: object): Promise<unknown>;
  delete(holon: string, lens: string, key: string): Promise<boolean>;
  getAll(holon: string, lens: string): Promise<unknown[]>;
}
