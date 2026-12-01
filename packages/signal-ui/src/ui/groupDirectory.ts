// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Signal groups the bot is in, cached. Signal pushes no participant events
 * to the REST API, so membership is re-read on a group UPDATE message, when
 * an unknown sender speaks (once), and on a timer — every sender check reads
 * from here, never from the network.
 *
 * Participants are keyed by ACI (account UUID): that is what member keys
 * derive from. A member whose ACI the API does not report is left out (they
 * cannot be seated until it is known); phone numbers are kept only to
 * recognise the bot itself and never become ids.
 */
import type { ChatParticipant } from '@holons/core/sandbox';
import type { Log } from '@holons/chat-ui';
import { aciOf, phoneDigits } from '../transport/envelope.js';
import type {
  RestGroup,
  RestGroupMember,
  SignalApi,
} from '../transport/rest.js';

export interface SignalGroup {
  /** Raw group id (`groupInfo.groupId`, `internal_id`) — the chat id. */
  id: string;
  /** API id for sending (`group.…`). */
  apiId: string;
  name: string;
  participants: ChatParticipant[];
  /** The bot is a full member (not just invited). */
  joined: boolean;
}

function member(m: RestGroupMember | string): {
  uuid: string | null;
  number: string | null;
} {
  if (typeof m === 'string')
    return { uuid: aciOf(m), number: aciOf(m) ? null : phoneDigits(m) };
  return { uuid: aciOf(m.uuid), number: phoneDigits(m.number) };
}

/** A REST group → the sandbox's view of it (pure). */
export function toSignalGroup(
  raw: RestGroup,
  names: (uuid: string) => string | undefined = () => undefined
): SignalGroup {
  const admins = new Set(
    (raw.admins ?? [])
      .map(a => member(a).uuid)
      .filter((u): u is string => Boolean(u))
  );
  const participants: ChatParticipant[] = [];
  const seen = new Set<string>();
  for (const m of raw.members ?? []) {
    const { uuid } = member(m);
    if (!uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    const name = names(uuid);
    participants.push({
      id: uuid,
      ...(name ? { name } : {}),
      ...(admins.has(uuid) ? { admin: true } : {}),
    });
  }
  return {
    id: raw.internal_id,
    apiId: raw.id,
    name: raw.name?.trim() || 'Signal group',
    participants,
    joined: raw.member !== false,
  };
}

/** The bot's ACI, found as the member entry carrying the bot's number. */
export function botAciFrom(
  groups: RestGroup[],
  botNumber: string | null
): string | null {
  if (!botNumber) return null;
  for (const g of groups)
    for (const m of [...(g.members ?? []), ...(g.admins ?? [])]) {
      const { uuid, number } = member(m);
      if (uuid && number === botNumber) return uuid;
    }
  return null;
}

/** Re-read groups at most this often on demand. */
export const MIN_REFRESH_MS = 5_000;

export class SignalGroupDirectory {
  private groups = new Map<string, SignalGroup>();
  private raw: RestGroup[] = [];
  private lastFetch = Number.NEGATIVE_INFINITY;
  private inflight: Promise<void> | null = null;
  /** Display names learned from messages (sourceName), by ACI. */
  private readonly names = new Map<string, string>();

  constructor(
    private readonly api: Pick<SignalApi, 'listGroups'>,
    private readonly log?: Log,
    private readonly now: () => number = Date.now
  ) {}

  /** Remember a display name seen on a message. */
  learnName(uuid: string, name: string | null): void {
    if (name) this.names.set(uuid, name);
  }

  nameOf(uuid: string): string | undefined {
    return this.names.get(uuid);
  }

  /** Re-read every group (coalesced; throttled unless forced). */
  async refresh(force = false): Promise<void> {
    if (!force && this.now() - this.lastFetch < MIN_REFRESH_MS) return;
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      try {
        const raw = await this.api.listGroups();
        this.raw = raw;
        this.lastFetch = this.now();
        const next = new Map<string, SignalGroup>();
        for (const r of raw) {
          if (!r?.internal_id || r.blocked) continue;
          next.set(
            r.internal_id,
            toSignalGroup(r, u => this.names.get(u))
          );
        }
        this.groups = next;
      } catch (err) {
        this.log?.warn('Could not list Signal groups', { error: String(err) });
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  /**
   * A group from a list at most `maxAgeMs` old (re-read otherwise). Null
   * when the re-read fails: a write is never let through on a stale roster.
   */
  async fresh(id: string, maxAgeMs: number): Promise<SignalGroup | null> {
    if (maxAgeMs <= 0 || this.now() - this.lastFetch > maxAgeMs) {
      const before = this.lastFetch;
      await this.refresh(true);
      if (this.lastFetch === before) return null;
    }
    return this.groups.get(id) ?? null;
  }

  /** A group by raw id, fetching the list once when unknown. */
  async get(id: string): Promise<SignalGroup | null> {
    if (!this.groups.has(id)) await this.refresh();
    return this.groups.get(id) ?? null;
  }

  peek(id: string): SignalGroup | null {
    return this.groups.get(id) ?? null;
  }

  all(): SignalGroup[] {
    return [...this.groups.values()];
  }

  botAci(botNumber: string | null): string | null {
    return botAciFrom(this.raw, botNumber);
  }
}
