// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Chat participants -> holon members, through core. Each participant gets a
 * member key derived server-side from NOSTR_DERIVATION_SECRET by the
 * transport's rule (`deriveWhatsAppNostrKey`, `deriveSignalNostrKey` — the
 * same secret the Telegram bot derives its members' keys from); their phone
 * number, LID or ACI never leaves this process, only the derived pubkey
 * does. The group's roster is written into the holon's signed member log
 * with `syncMembersLog`, under the rules in `@holons/core/sandbox` (never
 * pruned wholesale; founded only for holons the bot created). A participant
 * who leaves is unseated one by one.
 */
import {
  desiredRoster,
  planKeyMigration,
  rosterSyncOptions,
  type KeyMigration,
  type ChatBinding,
  type ChatParticipant,
} from '@holons/core/sandbox';
import type { Log } from './types.js';

type Role = 'admin' | 'member';

/** The core operations membership needs — injected so tests need no relays. */
export interface MembershipOps {
  readonly botPubkey: string;
  syncMembersLog(
    holon: string,
    desired: Map<string, Role>,
    opts: { prune: boolean; founding: boolean }
  ): Promise<{
    founded: boolean;
    added: string[];
    removed: string[];
    changed: string[];
  }>;
  removeMember(holon: string, pubkey: string): Promise<unknown>;
  members(holon: string): Promise<Map<string, Role>>;
  getProfile(holon: string, pubkey: string): Promise<unknown>;
  putProfile(
    holon: string,
    record: { id: string; first_name: string }
  ): Promise<unknown>;
}

/** Wire the ops to a real HoloSphere instance through `@holons/core`. */
export async function coreMembershipOps(hs: any): Promise<MembershipOps> {
  const protocol = await import('@holons/core/protocol');
  return {
    botPubkey: String(hs.currentPubkey ?? '').toLowerCase(),
    syncMembersLog: (holon, desired, opts) =>
      protocol.syncMembersLog(hs, holon, desired, opts),
    removeMember: (holon, pubkey) =>
      protocol.removeHolonMember(hs, holon, pubkey),
    members: holon => protocol.holonMembers(hs, holon),
    getProfile: (holon, pubkey) => hs.get(holon, 'users', pubkey),
    putProfile: (holon, record) => hs.put(holon, 'users', record),
  };
}

export interface MembershipOptions {
  /**
   * Move members seated under a key derived from one of their aliases to
   * the key of their canonical id, once (WhatsApp: phone number → LID).
   */
  migrateAliasKeys?: boolean;
}

export class MembershipSync {
  /** `<holon> <old key>` pairs already moved (or found not seated). */
  private readonly migrated = new Set<string>();

  constructor(
    private readonly ops: MembershipOps,
    /** The transport's key rule: participant id -> member pubkey. */
    private readonly keyOf: (participantId: string) => string,
    private readonly log?: Log,
    private readonly options: MembershipOptions = {}
  ) {}

  /**
   * Move people from alias-derived keys to their canonical key, through the
   * core rule (`planKeyMigration`): the new key is seated with the old
   * key's role, the old key unseated, the display name carried over. Each
   * old key is handled once per process; a moved key is no longer seated,
   * so running it again is a no-op. Returns how many keys moved.
   */
  async migrateKeys(
    binding: ChatBinding,
    participants: ChatParticipant[]
  ): Promise<number> {
    if (!this.options.migrateAliasKeys) return 0;
    const holon = binding.holonId;
    const pairs: KeyMigration[] = [];
    for (const p of participants) {
      const to = this.memberKey(p);
      for (const alias of p.aliases ?? []) {
        let from: string;
        try {
          from = this.keyOf(alias);
        } catch {
          continue;
        }
        if (from === to || this.migrated.has(`${holon} ${from}`)) continue;
        pairs.push({ from, to });
      }
    }
    if (!pairs.length || !(await this.botIsAdmin(holon))) return 0;
    const seated = await this.ops.members(holon);
    const plan = planKeyMigration(seated, pairs, [this.ops.botPubkey]);
    if (plan.seat.size)
      await this.ops.syncMembersLog(holon, plan.seat, {
        prune: false,
        founding: false,
      });
    for (const from of plan.unseat) {
      const to = pairs.find(p => p.from.toLowerCase() === from)?.to;
      try {
        await this.ops.removeMember(holon, from);
      } catch (err) {
        this.log?.warn('Could not unseat an old member key', {
          error: String(err),
        });
        continue;
      }
      if (to) await this.carryProfile(holon, from, to);
    }
    for (const p of pairs) this.migrated.add(`${holon} ${p.from}`);
    if (plan.unseat.length)
      this.log?.info('Moved members to their stable key', {
        holon,
        moved: plan.unseat.length,
      });
    return plan.unseat.length;
  }

  private async carryProfile(holon: string, from: string, to: string) {
    try {
      const [old, current] = await Promise.all([
        this.ops.getProfile(holon, from),
        this.ops.getProfile(holon, to),
      ]);
      const name = (old as { first_name?: unknown } | null)?.first_name;
      if (!current && typeof name === 'string' && name.trim())
        await this.ops.putProfile(holon, { id: to, first_name: name });
    } catch (err) {
      this.log?.debug('Profile carry-over skipped', { error: String(err) });
    }
  }

  /** A participant's member pubkey (stable per chat account). */
  memberKey(p: Pick<ChatParticipant, 'id'>): string {
    return this.keyOf(p.id);
  }

  /** The participant's role in the holon's signed log, if seated. */
  async holonRole(
    holonId: string,
    p: Pick<ChatParticipant, 'id'>
  ): Promise<Role | null> {
    try {
      return (await this.ops.members(holonId)).get(this.memberKey(p)) ?? null;
    } catch {
      return null;
    }
  }

  /** Whether the bot's key can seat people in this holon. */
  async botIsAdmin(holonId: string): Promise<boolean> {
    try {
      return (
        (await this.ops.members(holonId)).get(this.ops.botPubkey) === 'admin'
      );
    } catch {
      return false;
    }
  }

  /**
   * Bring the holon's membership in line with the group: every participant
   * seated (admins as admins), names written for people without a profile.
   * Never removes anyone (see `rosterSyncOptions`).
   */
  async syncGroup(
    binding: ChatBinding,
    participants: ChatParticipant[]
  ): Promise<void> {
    const opts = rosterSyncOptions(binding.mode);
    if (!opts.founding && !(await this.botIsAdmin(binding.holonId))) {
      this.log?.warn(
        'Bot is not an admin of the linked holon — membership not synced',
        {
          holon: binding.holonId,
        }
      );
      return;
    }
    await this.migrateKeys(binding, participants).catch(err =>
      this.log?.warn('Key migration failed', { error: String(err) })
    );
    const desired = desiredRoster(participants, p => this.memberKey(p), [
      this.ops.botPubkey,
    ]);
    const result = await this.ops.syncMembersLog(
      binding.holonId,
      desired,
      opts
    );
    if (result.founded || result.added.length || result.changed.length) {
      this.log?.info('Holon membership synced from group', {
        holon: binding.holonId,
        founded: result.founded,
        added: result.added.length,
        changed: result.changed.length,
      });
    }
    for (const p of participants) {
      if (!p.name) continue;
      const id = this.memberKey(p);
      try {
        const existing = await this.ops.getProfile(binding.holonId, id);
        if (!existing)
          await this.ops.putProfile(binding.holonId, {
            id,
            first_name: p.name,
          });
      } catch (err) {
        this.log?.debug('Profile write skipped', { error: String(err) });
      }
    }
  }

  /** Unseat participants who left (or were removed from) the group. */
  async removeParticipants(
    binding: ChatBinding,
    participants: ChatParticipant[]
  ): Promise<void> {
    if (!(await this.botIsAdmin(binding.holonId))) return;
    const seated = await this.ops.members(binding.holonId);
    for (const p of participants) {
      const key = this.memberKey(p);
      if (key === this.ops.botPubkey || !seated.has(key)) continue;
      try {
        await this.ops.removeMember(binding.holonId, key);
      } catch (err) {
        this.log?.warn('Could not unseat a member who left', {
          error: String(err),
        });
      }
    }
  }
}
