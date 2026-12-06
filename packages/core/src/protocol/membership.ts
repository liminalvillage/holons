// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The ONE rule for "does this key count for this holon, at that moment".
 *
 * The answer is itself a fold over signed events: holosphere's `_members`
 * log (a genesis key, ambassadors adding and removing keys, folded as-of-time so
 * a removed key keeps the writes it signed while it was in). Core wraps that
 * fold — `buildTimeline` — and adds the two things holosphere leaves to the
 * app: what to do before a holon has been founded, and how the existing
 * membership (the `users` lens the bot maintains) becomes signed ops.
 *
 * Who is allowed to define reality is the product of previously signed
 * reality. Genesis is the base case.
 */

import { buildTimeline, type MembershipEnvelope } from 'holosphere/signing.js';
import { membersEvents } from 'holosphere/authority.js';
import type { HoloSphere } from 'holosphere';
import type { AcceptedActors, Role } from './types.js';

export type { MembershipEnvelope };

/**
 * The actors a holon's signed membership log defines. `null` when the log
 * has no genesis (nothing to anchor trust to — use `bootstrapActors`).
 * `genesis` pins the anchor; without it the earliest self-signed genesis is
 * trusted on first use.
 */
export function actorsFromMembersLog(events: MembershipEnvelope[], genesis?: string | null): AcceptedActors | null {
  const tl = buildTimeline(events ?? [], genesis ?? undefined);
  if (!tl.genesisPub) return null;
  return {
    source: 'log',
    genesis: tl.genesisPub,
    isAcceptedAt: (pub, at) => tl.isAuthorizedAt(pub, at),
    roleAt: (pub, at) => tl.roleAt(pub, at),
    rankAt: (pub, at) => tl.rankAt(pub, at),
    voids: (pub, at, id, lens) => tl.voids(pub, at, id, lens),
  };
}

export interface BootstrapInput {
  /** Keys that count as members (the holon key, members' derived keys, linked keys, trusted pubkeys). */
  members: Iterable<string>;
  /** Keys that also count as ambassadors (the holon key, `settings.admin` members). */
  ambassadors?: Iterable<string>;
  /** The holon key, when known — reported as the anchor. */
  genesis?: string | null;
}

/**
 * Time-blind actors for a holon nobody has founded yet: the CURRENT list,
 * applied to every moment. Reads reduce, but the result is provisional
 * (`source: 'bootstrap'`) — a UI says so.
 */
export function bootstrapActors(input: BootstrapInput): AcceptedActors {
  const ambassadors = new Set([...(input.ambassadors ?? [])].map((k) => k.toLowerCase()));
  const members = new Set([...(input.members ?? [])].map((k) => k.toLowerCase()));
  for (const a of ambassadors) members.add(a);
  return {
    source: 'bootstrap',
    genesis: input.genesis ?? null,
    isAcceptedAt: (pub) => members.has(String(pub).toLowerCase()),
    roleAt: (pub) => {
      const k = String(pub).toLowerCase();
      return ambassadors.has(k) ? 'admin' : members.has(k) ? 'member' : null;
    },
  };
}

/** The signed log when it has a genesis, the bootstrap list otherwise. */
export function resolveAcceptedActors(input: {
  membersLog?: MembershipEnvelope[] | null;
  genesis?: string | null;
  bootstrap?: BootstrapInput | null;
}): AcceptedActors {
  const fromLog = input.membersLog?.length ? actorsFromMembersLog(input.membersLog, input.genesis) : null;
  if (fromLog) return fromLog;
  return bootstrapActors(input.bootstrap ?? { members: [], genesis: input.genesis ?? null });
}

/**
 * The signed `_members` envelopes the instance holds for a holon (verified
 * on apply), as every reader folds them: every op, and only the genesis the
 * genesis rule admits (holosphere/genesis.js — a self-certifying id's
 * founder, a Telegram id's bot keys, a pubkey holon's own key, or the
 * founder this reader pinned on first use). A backdated genesis by any other
 * key never reaches `actorsFromMembersLog`.
 */
export async function readMembersLog(hs: HoloSphere, holon: string): Promise<MembershipEnvelope[]> {
  await hs.ready();
  return membersEvents(hs.store, String(holon)) as MembershipEnvelope[];
}

/**
 * The `at` for a new `_members` op: now, but strictly after the log's latest
 * entry. Ops fold by (time, id), so an op in the same second as the seat
 * that authorizes it could sort first and count for nothing.
 */
export async function nextMembersAt(hs: HoloSphere, holon: string): Promise<number> {
  let now = Math.floor(Date.now() / 1000);
  for (const e of await readMembersLog(hs, String(holon))) if (e.created_at >= now) now = e.created_at + 1;
  return now;
}

export interface MembersSyncResult {
  founded: boolean;
  added: string[];
  removed: string[];
  /** Keys whose role changed (removed then re-added). */
  changed: string[];
}

export interface MembersSyncOptions {
  /**
   * Unseat keys that are in the log but not in `desired` (default true) —
   * only the keys THIS instance seated: a seat another ambassador granted (a
   * person approved by key from a screen, say) is theirs to keep, and the
   * instance's roster never knew about it. Pass false when `desired` may be
   * incomplete — a roster read that came back empty on a cold start must
   * never be taken as "nobody is a member": removal is as-of-time, so every
   * write those keys make until they are re-added would be lost to every
   * reader.
   */
  prune?: boolean;
  /**
   * Found the holon when its log is empty (default true). Pass false when
   * this key must only ever ADD to a log someone else started — a bridge
   * from another holon's roster, say — so a relay hiccup that reads the log
   * as empty never plants a competing genesis.
   */
  founding?: boolean;
}

/**
 * Bring a holon's signed `_members` log in line with `desired` (pubkey →
 * role), signing with the instance key. Founds the holon on first use (the
 * instance key becomes genesis ambassador), then adds, removes and re-roles the
 * difference. Idempotent: an unchanged roster issues nothing. The instance
 * must hold the holon key (or an ambassador key) for the ops to count.
 */
export async function syncMembersLog(hs: HoloSphere, holon: string, desired: Map<string, Role>, opts: MembersSyncOptions = {}): Promise<MembersSyncResult> {
  const result: MembersSyncResult = { founded: false, added: [], removed: [], changed: [] };
  const h = String(holon ?? '').trim();
  // An address (`holon/lens`, `holon/lens/id`) is not a holon. A caller that
  // slips one through would FOUND a membership log for it on the relays — a
  // signed genesis nobody can un-publish — so refuse here, at the one door.
  if (!h || h.includes('/')) throw new Error(`syncMembersLog: '${h}' is not a holon id`);
  const want = new Map<string, Role>();
  for (const [k, r] of desired) want.set(k.toLowerCase(), r === 'admin' ? 'admin' : 'member');
  const me = hs.currentPubkey.toLowerCase();

  let current = await hs.getMembers(h);
  if (!current.size) {
    if (opts.founding === false) return result;
    await hs.foundHolon(h);
    result.founded = true;
    current = await hs.getMembers(h);
  }
  // Ops are folded by (time, id): a remove and a re-add of one key in the
  // same second would sort `add` before `remove` and drop the key, so the
  // re-add is stamped one second later. For the same reason every op here is
  // stamped AFTER the log's latest entry — a key seated as ambassador this very
  // second could otherwise see its own adds sort before its seat and count
  // for nothing.
  const now = await nextMembersAt(hs, h);
  for (const [pub, role] of want) {
    if (pub === me) continue; // genesis is an ambassador by construction
    const have = current.get(pub);
    if (have === role) continue;
    if (have) {
      await hs.removeMember(h, pub, { at: now });
      await hs.addMember(h, pub, role, { at: now + 1 });
      result.changed.push(pub);
    } else {
      await hs.addMember(h, pub, role, { at: now });
      result.added.push(pub);
    }
  }
  if (opts.prune === false) return result;
  const seatedBy = seatAuthors(await readMembersLog(hs, h));
  for (const pub of current.keys()) {
    if (pub === me || want.has(pub) || seatedBy.get(pub) !== me) continue;
    await hs.removeMember(h, pub, { at: now });
    result.removed.push(pub);
  }
  return result;
}

/**
 * Seat `keys` as members of a holon someone already founded — add-only (a
 * key already seated keeps its role; nobody is unseated) and NEVER founding:
 * an unfounded holon gets no genesis from here, so nothing written before
 * is hidden behind one. Returns the keys that hold a seat afterwards. The
 * ops count only where this instance's key is an ambassador
 * (`isAmbassadorOf`).
 */
export async function seatMembers(hs: HoloSphere, holon: string, keys: Iterable<string>): Promise<string[]> {
  const want = [...new Set([...keys].map((k) => String(k).toLowerCase()))];
  const current = await hs.getMembers(String(holon));
  if (!current.size) return [];
  const desired = new Map<string, Role>();
  for (const k of want) if (!current.has(k)) desired.set(k, 'member');
  if (desired.size) await syncMembersLog(hs, String(holon), desired, { prune: false, founding: false });
  const after = await hs.getMembers(String(holon));
  return want.filter((k) => after.has(k));
}

/** Whether this instance's key is an ambassador (admin) in the holon's members log. */
export async function isAmbassadorOf(hs: HoloSphere, holon: string): Promise<boolean> {
  try {
    return (await hs.getMembers(String(holon))).get(String(hs.currentPubkey ?? '').toLowerCase()) === 'admin';
  } catch {
    return false;
  }
}

/**
 * Who seated each currently seated key: the author of the add that holds, as
 * the timeline folds it (holosphere `buildTimeline` — the one fold: genesis
 * first, gated by `maySeat`, the founder's seat the founder's own, a severed
 * key's unseen ops void). Lowercase keys.
 */
export function seatAuthors(events: MembershipEnvelope[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const [pub, author] of buildTimeline(events ?? []).seatedBy()) out.set(String(pub).toLowerCase(), String(author).toLowerCase());
  return out;
}
