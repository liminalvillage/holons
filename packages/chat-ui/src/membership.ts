// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Chat participants -> holon members, through core. Each participant gets a
 * member key from the deployment's key custody (`chatKeys`, the same custody
 * the Telegram bot derives its members' keys from); their phone
 * number, LID or ACI never leaves this process, only the derived pubkey
 * does. The group's roster is written into the holon's signed member log
 * with `syncMembersLog`, under the rules in `@holons/core/sandbox` (never
 * pruned wholesale; founded only for holons the bot created). A participant
 * who leaves is unseated one by one.
 *
 * Names and photos: each participant's chat name (and, where the transport
 * gives one, their hosted profile photo) goes into their `users` record and
 * their own kind 0, signed with their member key, under the rules in
 * `@holons/core/identity` (`planChatProfile`: never over a name the member
 * set; `chatProfileEvent`: never over fields another client set).
 *
 * Private by default: holon records are readable by anyone unless the holon
 * is locked, so a participant's photo and public profile wait until that
 * person has signed in (`signedIn`), and until then their name is written
 * only where the holon's `users` are locked.
 */
import {
  desiredRoster,
  planKeyMigration,
  rosterSyncOptions,
  type KeyMigration,
  type ChatBinding,
  type ChatParticipant,
} from '@holons/core/sandbox';
import {
  CHAT_PROFILE_RECHECK_MS,
  chatProfileDue,
  chatProfileEvent,
  chatProfileFingerprint,
  planChatProfile,
  type ChatProfileContent,
  type ProfileMeta,
} from '@holons/core/identity';
import type { NostrSigner } from '@holons/core/holosphere';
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
  /**
   * Seat keys as members of an already-founded holon: add-only, never
   * founding (`@holons/core/protocol` seatMembers). Returns the keys seated.
   */
  seatMembers?(holon: string, keys: string[]): Promise<string[]>;
  getProfile(holon: string, pubkey: string): Promise<unknown>;
  putProfile(
    holon: string,
    record: { id: string; first_name?: string; [field: string]: unknown }
  ): Promise<unknown>;
  /** The newest kind 0 per key on the relays (one bounded query). */
  fetchProfiles?(pubkeys: string[]): Promise<Map<string, ProfileMeta>>;
  /** Whether only the holon's members can read its `users` (absent = no). */
  usersLocked?(holon: string): Promise<boolean>;
  /** Publish a signed event to the relays. */
  publishEvent?(event: unknown): void;
}

/** Wire the ops to a real HoloSphere instance through `@holons/core`. */
export async function coreMembershipOps(hs: any): Promise<MembershipOps> {
  const protocol = await import('@holons/core/protocol');
  const identity = await import('@holons/core/identity');
  const privacy = await import('@holons/core/privacy');
  return {
    botPubkey: String(hs.currentPubkey ?? '').toLowerCase(),
    syncMembersLog: (holon, desired, opts) =>
      protocol.syncMembersLog(hs, holon, desired, opts),
    removeMember: (holon, pubkey) =>
      protocol.removeHolonMember(hs, holon, pubkey),
    members: holon => protocol.holonMembers(hs, holon),
    seatMembers: (holon, keys) => protocol.seatMembers(hs, holon, keys),
    getProfile: (holon, pubkey) => hs.get(holon, 'users', pubkey),
    putProfile: (holon, record) => hs.put(holon, 'users', record),
    fetchProfiles: pubkeys => identity.fetchProfiles(hs, pubkeys),
    usersLocked: holon => privacy.isLocked(hs, { holon, lens: 'users' }),
    publishEvent: event => hs.publishNostrEvents(event),
  };
}

export interface MembershipOptions {
  /**
   * Whether the person behind a member key has signed in: only then may
   * their photo and name be made public. Absent = nobody has.
   */
  signedIn?: (pubkey: string) => Promise<boolean>;
  /**
   * Move members seated under a key derived from one of their aliases to
   * the key of their canonical id, once (WhatsApp: phone number → LID).
   */
  migrateAliasKeys?: boolean;
  /**
   * The member's own signer (`ChatKeys.memberSigner`): with it, each
   * participant's name and photo are published as their kind 0.
   */
  signerOf?: (participantId: string) => NostrSigner;
  /** Publish members' kind 0 (CHAT_PUBLISH_PROFILES; default true). */
  publishProfiles?: boolean;
  /**
   * A participant's hosted profile photo: a URL, null when the chat shows
   * none, undefined when it could not tell. Absent on transports without photos.
   */
  profilePicture?: (
    participantId: string
  ) => Promise<string | null | undefined>;
  /** How often an unchanged profile is checked again (default a day). */
  profileRecheckMs?: number;
  now?: () => number;
}

interface DueProfile {
  participantId: string;
  pubkey: string;
  content: ChatProfileContent;
  fingerprint: string;
}

export class MembershipSync {
  /** `<holon> <old key>` pairs already moved (or found not seated). */
  private readonly migrated = new Set<string>();
  /** Per member key: what its kind 0 was last checked to say, and when. */
  private readonly published = new Map<
    string,
    { fingerprint: string; at: number }
  >();
  /** Per chat: the binding last synced and when its profiles last ran. */
  private readonly bound = new Map<
    string,
    { binding: ChatBinding; at: number }
  >();
  private readonly profileRuns = new Map<string, Promise<void>>();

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
      if (!(await this.hasSignedIn(to)) && !(await this.usersLocked(holon)))
        return;
      if (!current && typeof name === 'string' && name.trim())
        await this.ops.putProfile(holon, { id: to, first_name: name });
    } catch (err) {
      this.log?.debug('Profile carry-over skipped', { error: String(err) });
    }
  }

  private async hasSignedIn(pubkey: string): Promise<boolean> {
    try {
      return (await this.options.signedIn?.(pubkey)) === true;
    } catch {
      return false;
    }
  }

  private async usersLocked(holon: string): Promise<boolean> {
    try {
      return (await this.ops.usersLocked?.(holon)) === true;
    } catch {
      return false;
    }
  }

  /**
   * Someone just signed in: their groups' profiles are due now, not at the
   * next recheck (the next message in a group runs it).
   */
  profilesDue(): void {
    for (const seen of this.bound.values()) seen.at = -Infinity;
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
  /**
   * Seat account keys in a holon someone already founded (a person code:
   * the account joins its person's holon). Add-only, never founding.
   */
  async seatKeys(holonId: string, keys: string[]): Promise<string[]> {
    if (!this.ops.seatMembers) return [];
    return this.ops.seatMembers(holonId, keys);
  }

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
    await this.syncProfiles(binding, participants);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /**
   * Re-check a group's names and photos if the last run is older than the
   * recheck interval — cheap to call on every message; never waits for the
   * work (errors are logged). Only for groups synced in this process.
   */
  refreshProfiles(chatId: string, participants: ChatParticipant[]): void {
    const seen = this.bound.get(chatId);
    if (!seen) return;
    const every = this.options.profileRecheckMs ?? CHAT_PROFILE_RECHECK_MS;
    if (this.now() - seen.at < every) return;
    void this.syncProfiles(seen.binding, participants).catch(err =>
      this.log?.warn('Profile refresh failed', { error: String(err) })
    );
  }

  /**
   * Write each signed-in participant's chat name and photo into their
   * `users` record and publish their kind 0 (signed with their own key) when
   * it changed or was last checked a recheck interval ago; for the others,
   * the name alone and only in a locked holon. One run per chat at a time.
   */
  async syncProfiles(
    binding: ChatBinding,
    participants: ChatParticipant[]
  ): Promise<void> {
    const running = this.profileRuns.get(binding.chatId);
    if (running) return running;
    this.bound.set(binding.chatId, { binding, at: this.now() });
    const run = this.runProfiles(binding, participants).finally(() =>
      this.profileRuns.delete(binding.chatId)
    );
    this.profileRuns.set(binding.chatId, run);
    return run;
  }

  private async runProfiles(
    binding: ChatBinding,
    participants: ChatParticipant[]
  ): Promise<void> {
    const holon = binding.holonId;
    const publish =
      this.options.publishProfiles !== false &&
      !!this.options.signerOf &&
      !!this.ops.fetchProfiles &&
      !!this.ops.publishEvent;
    const every = this.options.profileRecheckMs ?? CHAT_PROFILE_RECHECK_MS;
    const due: DueProfile[] = [];
    const locked = await this.usersLocked(holon);
    for (const p of participants) {
      let pubkey: string;
      try {
        pubkey = this.memberKey(p);
      } catch {
        continue;
      }
      if (pubkey === this.ops.botPubkey) continue;
      const signedIn = await this.hasSignedIn(pubkey);
      if (!signedIn && !locked) continue;
      // Looking a photo up also hosts it at a public address.
      let picture: string | null | undefined;
      if (signedIn && this.options.profilePicture) {
        try {
          picture = await this.options.profilePicture(p.id);
        } catch {
          picture = undefined;
        }
      }
      if (!p.name && picture === undefined) continue;
      try {
        const record = await this.ops.getProfile(holon, pubkey);
        const plan = planChatProfile({
          pubkey,
          chatName: p.name,
          picture,
          record,
        });
        if (plan.record)
          await this.ops.putProfile(
            holon,
            plan.record as { id: string; [field: string]: unknown }
          );
        if (!publish || !signedIn || !plan.content) continue;
        const fingerprint = chatProfileFingerprint(plan.content);
        if (
          chatProfileDue(
            this.published.get(pubkey),
            fingerprint,
            this.now(),
            every
          )
        )
          due.push({
            participantId: p.id,
            pubkey,
            content: plan.content,
            fingerprint,
          });
      } catch (err) {
        this.log?.debug('Profile write skipped', { error: String(err) });
      }
    }
    if (due.length) await this.publishProfiles(due);
  }

  /** Sign and publish the kind 0s that differ from what the relays hold. */
  private async publishProfiles(due: DueProfile[]): Promise<void> {
    let current: Map<string, ProfileMeta>;
    try {
      current = await this.ops.fetchProfiles!(due.map(d => d.pubkey));
    } catch (err) {
      // Without the current profile a write could drop fields another
      // client set: try again on the next run.
      this.log?.warn('Could not read members’ profiles', {
        error: String(err),
      });
      return;
    }
    let sent = 0;
    for (const d of due) {
      try {
        const template = chatProfileEvent(
          current.get(d.pubkey.toLowerCase()),
          d.content,
          Math.floor(this.now() / 1000)
        );
        if (template) {
          const signer = this.options.signerOf!(d.participantId);
          if (signer.pubkey.toLowerCase() !== d.pubkey.toLowerCase())
            throw new Error('member signer does not match the member key');
          this.ops.publishEvent!(signer.sign(template));
          sent += 1;
        }
        this.published.set(d.pubkey, {
          fingerprint: d.fingerprint,
          at: this.now(),
        });
      } catch (err) {
        this.log?.warn('Could not publish a member profile', {
          error: String(err),
        });
      }
    }
    if (sent) this.log?.info('Published member profiles', { count: sent });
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
