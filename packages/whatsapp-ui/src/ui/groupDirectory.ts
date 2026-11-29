// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Group metadata cache. Who is in a group (and who is admin) is asked of
 * WhatsApp once, cached, and refreshed when participants change — every
 * message's sender check reads from here, never from the network.
 */
import type { ChatParticipant } from '@holons/core/sandbox';
import { toChatParticipant, type RawParticipant } from '../transport/jid.js';
import type { Log } from '../utils/logger.js';

/** The slice of Baileys' `GroupMetadata` read here. */
export interface RawGroupMetadata {
  id: string;
  subject: string;
  participants: RawParticipant[];
}

export interface GroupInfo {
  id: string;
  subject: string;
  participants: ChatParticipant[];
  /** The raw metadata, handed back to Baileys as its group cache. */
  raw: RawGroupMetadata;
  fetchedAt: number;
}

export type FetchGroupMetadata = (jid: string) => Promise<RawGroupMetadata>;

/** Safety-net refresh even without participant events. */
export const GROUP_TTL_MS = 15 * 60 * 1000;

export class GroupDirectory {
  private readonly cache = new Map<string, GroupInfo>();
  private readonly inflight = new Map<string, Promise<GroupInfo | null>>();

  constructor(
    private readonly fetch: FetchGroupMetadata,
    private readonly log?: Log,
    private readonly now: () => number = Date.now
  ) {}

  /** Cached group info, fetched when missing or stale. Null when unreadable. */
  async get(jid: string): Promise<GroupInfo | null> {
    const hit = this.cache.get(jid);
    if (hit && this.now() - hit.fetchedAt < GROUP_TTL_MS) return hit;
    return this.refresh(jid);
  }

  /** Raw metadata for Baileys' `cachedGroupMetadata` option (no fetch). */
  peekRaw(jid: string): RawGroupMetadata | undefined {
    return this.cache.get(jid)?.raw;
  }

  /** Re-read a group from WhatsApp (participants changed, subject changed…). */
  async refresh(jid: string): Promise<GroupInfo | null> {
    const pending = this.inflight.get(jid);
    if (pending) return pending;
    const run = (async () => {
      try {
        return this.store(await this.fetch(jid));
      } catch (err) {
        this.log?.warn('Could not read group metadata', { error: String(err) });
        // A stale roster beats none for reads; the sender check stays strict
        // because it only ever trusts what WhatsApp last said.
        return this.cache.get(jid) ?? null;
      } finally {
        this.inflight.delete(jid);
      }
    })();
    this.inflight.set(jid, run);
    return run;
  }

  /** Store metadata Baileys pushed to us (groups.upsert). */
  store(raw: RawGroupMetadata): GroupInfo {
    const participants: ChatParticipant[] = [];
    for (const p of raw.participants ?? []) {
      const cp = toChatParticipant(p);
      if (cp) participants.push(cp);
    }
    const info: GroupInfo = {
      id: raw.id,
      subject: raw.subject ?? '',
      participants,
      raw,
      fetchedAt: this.now(),
    };
    this.cache.set(raw.id, info);
    return info;
  }

  forget(jid: string): void {
    this.cache.delete(jid);
  }
}
