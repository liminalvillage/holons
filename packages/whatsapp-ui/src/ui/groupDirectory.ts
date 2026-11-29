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

/** A phone-number JID's LID JID, when WhatsApp has told us (Baileys' LID mapping). */
export type ResolveLid = (pnJid: string) => Promise<string | null | undefined>;

/** Safety-net refresh even without participant events. */
export const GROUP_TTL_MS = 15 * 60 * 1000;

export class GroupDirectory {
  private readonly cache = new Map<string, GroupInfo>();
  private readonly inflight = new Map<string, Promise<GroupInfo | null>>();

  constructor(
    private readonly fetch: FetchGroupMetadata,
    private readonly log?: Log,
    private readonly now: () => number = Date.now,
    private readonly resolveLid?: ResolveLid
  ) {}

  /**
   * Cached group info no older than `maxAgeMs` (re-read otherwise). Null
   * when the re-read fails: a write is never let through on a stale roster.
   */
  async fresh(jid: string, maxAgeMs: number): Promise<GroupInfo | null> {
    const hit = this.cache.get(jid);
    if (hit && maxAgeMs > 0 && this.now() - hit.fetchedAt <= maxAgeMs)
      return hit;
    const next = await this.refresh(jid);
    return next && next !== hit ? next : null;
  }

  /**
   * Give participants addressed only by phone number their LID, so every
   * person has one stable id (and one member key) whichever way a group
   * addresses them. Unknown mappings are left as they are.
   */
  async withLids(raw: RawGroupMetadata): Promise<RawGroupMetadata> {
    if (!this.resolveLid) return raw;
    const participants = await Promise.all(
      (raw.participants ?? []).map(async p => {
        if (p.lid || String(p.id).endsWith('@lid')) return p;
        const pn = p.phoneNumber ?? p.id;
        if (!/@s\.whatsapp\.net$/.test(String(pn))) return p;
        try {
          const lid = await this.resolveLid!(String(pn));
          return lid && String(lid).endsWith('@lid')
            ? { ...p, lid: String(lid) }
            : p;
        } catch {
          return p;
        }
      })
    );
    return { ...raw, participants };
  }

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
        return this.store(await this.withLids(await this.fetch(jid)));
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
