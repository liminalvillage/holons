// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Invites: pending seats an email address can claim.
 *
 * An invite is a one-off key pair. Its SECRET is the token mailed to the
 * invitee (never stored, never on a relay); the invite record in the
 * organization's `invites` lens keeps only the public half, the role and the
 * team. The flow has two signatures and no shared secret on the wire:
 *
 *   1. createInvite   an admin (or a team's manager, for their team) writes
 *                     the pending seat and mails the link.
 *   2. redeemInvite   the invitee, signed in with their own key, signs a
 *                     redemption: "seat THIS key", proven with the token
 *                     (a Schnorr signature by the invite key over the org,
 *                     the invite and the key to seat).
 *   3. acceptRedemptions  anyone whose rank lets them seat that role (the
 *                     admin area runs it when an admin or manager opens it)
 *                     verifies the proof and seats the key in `_members` —
 *                     the team's log and/or the organization's.
 *
 * The redemption is written by a key that is not seated yet, so an enforced
 * read holds it as pending; acceptRedemptions reads both views. Nobody can
 * redirect a redemption: the proof binds the key it seats.
 *
 * On a members-only tenant relay (deploy/relay/) a key that is not seated
 * cannot even reach the relay to write its redemption. So an invite also
 * carries a NIP-43 relay CLAIM (holosphere/relay-access.js): createInvite asks
 * the relay for one targeted at the invite's key, and the link carries it
 * next to the token. The invitee joins the relay with it (kind 28934) before
 * anything else. The token signs the claim proof for their key, so the claim
 * is useless without the token; a lapsed claim only stops the relay
 * connection, never what the invite seats.
 */

import type { HoloSphere } from 'holosphere';
import { isRole, roleSatisfies } from 'holosphere/capabilities.js';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { generateSecretKey } from 'nostr-tools/pure';
import { signClaimProof, type RelayTicket } from 'holosphere/relay-access.js';
import { eventToItem } from 'holosphere/nostr-events.js';
import { normalizeEmail } from '../auth/magic-link.js';
import type { EmailMessage, EmailTransport } from '../notifications/email.js';
import { normalizePubkey } from '../users/keys.js';
import { setOrgRole, setTeamRole } from './members.js';
import { myRank, readOrganization } from './organization.js';
import { mayGrant, mayInOrg, orgSeatForTeamRole, teamRank } from './rbac.js';
import { seatsOf } from './seats.js';
import { readTeams } from './teams.js';
import {
  INVITES_LENS,
  ORG_EDITION,
  REDEMPTIONS_LENS,
  type Invite,
  type InviteRedemption,
  type InviteStatus,
  type Organization,
  type RbacRole,
} from './types.js';

export type { EmailMessage, EmailTransport };

const DAY_MS = 86_400_000;
const MESSAGE_DOMAIN = 'holons-org-invite-v1';

// ── pure ───────────────────────────────────────────────────────────────────

/** What an invite reads as now: a pending invite past its expiry is `expired`. */
export function inviteStatus(invite: Pick<Invite, 'status' | 'expiresAt'>, now: number = Date.now()): InviteStatus {
  if (invite.status === 'pending' && invite.expiresAt <= now) return 'expired';
  return invite.status;
}

/** The 32 bytes a redemption proof signs: the org, the invite and the key to seat. */
export function redemptionDigest(org: string, inviteId: string, pubkey: string): Uint8Array {
  return sha256(utf8ToBytes(`${MESSAGE_DOMAIN}:${org}:${inviteId}:${String(pubkey).toLowerCase()}`));
}

/** The token's public half (x-only hex); null when it is not a 32-byte hex secret. */
export function tokenPubkey(token: string): string | null {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/i.test(token)) return null;
  try {
    return bytesToHex(schnorr.getPublicKey(hexToBytes(token.toLowerCase())));
  } catch {
    return null;
  }
}

/** Sign a redemption proof with the invite token. */
export function signRedemption(token: string, org: string, inviteId: string, pubkey: string): string {
  if (!tokenPubkey(token)) throw new Error('signRedemption: not an invite token');
  return bytesToHex(schnorr.sign(redemptionDigest(org, inviteId, pubkey), hexToBytes(token.toLowerCase())));
}

/** Why a redemption does not seat anyone for this invite, or null when it does. */
export function whyNotRedeemable(invite: Invite | null | undefined, redemption: InviteRedemption, now: number = Date.now()): string | null {
  if (!invite) return 'no such invite';
  if (redemption.inviteId !== invite.id) return 'the redemption names another invite';
  const status = inviteStatus(invite, now);
  if (status !== 'pending') return `the invite is ${status}`;
  const key = normalizePubkey(redemption.pubkey);
  if (!key) return 'the redemption names no valid key';
  if (redemption.id !== `${invite.id}:${key}`) return 'the redemption id does not match';
  try {
    if (!schnorr.verify(String(redemption.proof), redemptionDigest(invite.org, invite.id, key), invite.invitePubkey)) return 'the proof does not verify';
  } catch {
    return 'the proof does not verify';
  }
  return null;
}

/**
 * The invite link: the token (and the relay claim, when the tenant relay
 * minted one) ride in the fragment, so they never reach a server log.
 */
export function inviteLink(baseUrl: string, org: string, inviteId: string, token: string, claim?: string | null): string {
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  const extra = claim ? `&claim=${encodeURIComponent(claim)}` : '';
  return `${base}/invite/${encodeURIComponent(org)}/${encodeURIComponent(inviteId)}#token=${token}${extra}`;
}

/** Read a link (or its fragment) back into its parts; null when it is not one. */
export function parseInviteLink(link: string): { org: string; inviteId: string; token: string; claim?: string } | null {
  const s = String(link ?? '');
  const m = /\/invite\/([^/?#]+)\/([^/?#]+)[^#]*#(?:.*&)?token=([0-9a-fA-F]{64})/.exec(s);
  if (!m) return null;
  const claim = /#(?:.*&)?claim=([^&]+)/.exec(s)?.[1];
  return { org: decodeURIComponent(m[1]), inviteId: decodeURIComponent(m[2]), token: m[3].toLowerCase(), ...(claim ? { claim: decodeURIComponent(claim) } : {}) };
}

/**
 * The NIP-43 ticket an invitee joins the tenant relay with: the link's claim
 * (targeted at the invite key) plus the token's proof that `pubkey` may use it.
 */
export function inviteRelayTicket(token: string, claim: string, pubkey: string): RelayTicket {
  if (!tokenPubkey(token)) throw new Error('inviteRelayTicket: not an invite token');
  const key = normalizePubkey(pubkey);
  if (!key) throw new Error('inviteRelayTicket: not a valid key');
  return { claim, proof: signClaimProof(claim, key, token.toLowerCase()) };
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The invite email. Plain text first; the HTML says the same. */
export function inviteEmail(opts: {
  orgName: string;
  link: string;
  role: RbacRole;
  teamName?: string | null;
  inviterName?: string | null;
  message?: string | null;
  expiresAt: number;
}): Omit<EmailMessage, 'to'> {
  const where = opts.teamName ? `${opts.teamName} (${opts.orgName})` : opts.orgName;
  const who = opts.inviterName ? `${opts.inviterName} invited you` : 'You are invited';
  const until = new Date(opts.expiresAt).toISOString().slice(0, 10);
  const note = opts.message?.trim() ? `\n\n"${opts.message.trim()}"` : '';
  const text =
    `${who} to join ${where} as ${opts.role}.${note}\n\n` +
    `Open this link to accept. It works until ${until}:\n\n${opts.link}\n\n` +
    `If you did not expect this, ignore this email.`;
  const html =
    `<p>${escapeHtml(who)} to join <strong>${escapeHtml(where)}</strong> as ${escapeHtml(opts.role)}.</p>` +
    (opts.message?.trim() ? `<blockquote>${escapeHtml(opts.message.trim())}</blockquote>` : '') +
    `<p><a href="${escapeHtml(opts.link)}">Accept the invitation</a> (works until ${until}).</p>` +
    `<p>If you did not expect this, ignore this email.</p>`;
  return { subject: `Join ${opts.orgName}`, text, html };
}

function normalizeInvite(raw: unknown): Invite | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<Invite>;
  if (typeof r.id !== 'string' || typeof r.org !== 'string' || !isRole(r.role) || typeof r.invitePubkey !== 'string') return null;
  const status = r.status === 'accepted' || r.status === 'revoked' ? r.status : 'pending';
  return {
    id: r.id,
    org: r.org,
    email: typeof r.email === 'string' ? r.email : '',
    role: r.role,
    team: typeof r.team === 'string' && r.team ? r.team : null,
    invitePubkey: r.invitePubkey.toLowerCase(),
    invitedBy: typeof r.invitedBy === 'string' ? r.invitedBy.toLowerCase() : '',
    createdAt: Number(r.createdAt) || 0,
    expiresAt: Number(r.expiresAt) || 0,
    status,
    ...(r.acceptedBy ? { acceptedBy: String(r.acceptedBy) } : {}),
    ...(Number(r.acceptedAt) ? { acceptedAt: Number(r.acceptedAt) } : {}),
    ...(Number(r.revokedAt) ? { revokedAt: Number(r.revokedAt) } : {}),
    ...(typeof r.message === 'string' && r.message.trim() ? { message: r.message.trim() } : {}),
  };
}

// ── I/O ────────────────────────────────────────────────────────────────────

/** Is the inviting key allowed to offer `role` in that scope? Throws with the reason when not. */
async function assertMayInvite(hs: HoloSphere, org: string, role: RbacRole, team: string | null, what: string): Promise<RbacRole | null> {
  const orgRank = await myRank(hs, org);
  if (!team) {
    if (!mayInOrg(orgRank, 'org.invites')) throw new Error(`${what}: your role (${orgRank ?? 'none'}) cannot invite to the organization`);
    if (!mayGrant(orgRank, role)) throw new Error(`${what}: your role (${orgRank}) cannot offer a ${role} seat`);
    return orgRank;
  }
  // A team invite: the team's manager (or an organization steward) — who must
  // also be a person of the organization, since the invite lives in its lens.
  if (!mayInOrg(orgRank, 'content')) throw new Error(`${what}: you are not a member of the organization`);
  const inTeam = teamRank(orgRank, await myRank(hs, team));
  if (!roleSatisfies(inTeam, 'team.members', { edition: ORG_EDITION })) throw new Error(`${what}: your role (${inTeam ?? 'none'}) cannot invite to this team`);
  if (!mayGrant(inTeam, role)) throw new Error(`${what}: your role (${inTeam}) cannot offer a ${role} seat`);
  return inTeam;
}

export interface CreateInviteInput {
  email: string;
  /** The seat's rank; the organization's default invite role when absent. */
  role?: RbacRole;
  /** A team holon of this organization, or null for an organization seat. */
  team?: string | null;
  message?: string;
  /** Mails the link when given; otherwise the caller hands the link over itself. */
  transport?: EmailTransport;
  /** The app's public URL the link points at (`<baseUrl>/invite/…`). */
  baseUrl?: string;
  inviterName?: string;
  now?: () => number;
  /** Injectable for specs. */
  secretKey?: Uint8Array;
  /**
   * The NIP-43 relay claim the link carries. Absent: asked from the tenant
   * relay (targeted at the invite key); null: none.
   */
  relayClaim?: string | null;
}

export interface CreatedInvite {
  invite: Invite;
  /** The secret: hand it to the invitee only (it is in the link). */
  token: string;
  link: string | null;
  /** The tenant relay's NIP-43 claim for this invite (in the link), or null when no relay minted one. */
  claim: string | null;
  emailed: boolean;
}

/** Write a pending seat and (with a transport) mail its link. */
export async function createInvite(hs: HoloSphere, org: string, input: CreateInviteInput): Promise<CreatedInvite> {
  const organization = await readOrganization(hs, org);
  if (!organization) throw new Error('createInvite: not an organization');
  const email = normalizeEmail(input?.email);
  if (!email) throw new Error('createInvite: a valid email is required');
  const role = input.role ?? organization.settings.defaultInviteRole;
  if (!isRole(role)) throw new Error(`createInvite: unknown role ${String(role)}`);
  const team = input.team || null;
  let teamName: string | null = null;
  if (team) {
    const t = (await readTeams(hs, org)).find((x) => x.id === team);
    if (!t || t.archived) throw new Error(`createInvite: unknown team ${team}`);
    teamName = t.name;
  }
  await assertMayInvite(hs, org, role, team, 'createInvite');

  const sk = input.secretKey ?? generateSecretKey();
  const token = bytesToHex(sk);
  const invitePubkey = tokenPubkey(token)!;
  const now = (input.now ?? Date.now)();
  const invite: Invite = {
    id: `inv_${invitePubkey.slice(0, 16)}`,
    org,
    email,
    role,
    team,
    invitePubkey,
    invitedBy: String(hs.currentPubkey ?? '').toLowerCase(),
    createdAt: now,
    expiresAt: now + organization.settings.inviteTtlDays * DAY_MS,
    status: 'pending',
    ...(input.message?.trim() ? { message: input.message.trim() } : {}),
  };
  await hs.put(org, INVITES_LENS, invite);

  const claim = input.relayClaim !== undefined ? input.relayClaim : await askRelayClaim(hs, invitePubkey);
  const link = input.baseUrl ? inviteLink(input.baseUrl, org, invite.id, token, claim) : null;
  let emailed = false;
  if (input.transport) {
    if (!link) throw new Error('createInvite: a baseUrl is needed to mail the link');
    const body = inviteEmail({ orgName: organization.name, link, role, teamName, inviterName: input.inviterName, message: invite.message, expiresAt: invite.expiresAt });
    await input.transport.send({ to: email, ...body });
    emailed = true;
  }
  return { invite, token, link, claim, emailed };
}

type RelayAccessResult = { relay: string; ok: boolean; message: string };
type RelayAccessHost = HoloSphere & {
  requestRelayClaim?: (opts: { to?: string | null }) => Promise<{ relay: string; claim: string } | null>;
  joinRelays?: (ticket: RelayTicket) => Promise<RelayAccessResult[]>;
};

/** A claim from the tenant relay targeted at the invite key; null when no relay mints one (community relays, local-only). */
async function askRelayClaim(hs: HoloSphere, invitePubkey: string): Promise<string | null> {
  const host = hs as RelayAccessHost;
  if (typeof host.requestRelayClaim !== 'function') return null;
  try {
    return (await host.requestRelayClaim({ to: invitePubkey }))?.claim ?? null;
  } catch {
    return null;
  }
}

/**
 * Join the tenant relay with an invite link's claim, as this instance's key,
 * so a newcomer can read the invite and write their redemption before they
 * are seated. One `{ relay, ok, message }` per relay that speaks NIP-43;
 * `[]` without a claim or such a relay.
 */
export async function joinWithInvite(hs: HoloSphere, input: { token: string; claim?: string | null }): Promise<RelayAccessResult[]> {
  if (!input?.claim) return [];
  const pubkey = normalizePubkey(String(hs.currentPubkey ?? ''));
  if (!pubkey) throw new Error('joinWithInvite: sign in first');
  const host = hs as RelayAccessHost;
  if (typeof host.joinRelays !== 'function') return [];
  return host.joinRelays(inviteRelayTicket(input.token, input.claim, pubkey));
}

/** One invite, normalized; null when absent. */
export async function readInvite(hs: HoloSphere, org: string, inviteId: string): Promise<Invite | null> {
  try {
    return normalizeInvite(await hs.get(org, INVITES_LENS, inviteId));
  } catch {
    return null;
  }
}

/** Every invite with its status now, newest first. */
export async function listInvites(hs: HoloSphere, org: string, now: number = Date.now()): Promise<Array<Invite & { state: InviteStatus }>> {
  const raw = ((await hs.getAll(org, INVITES_LENS)) ?? []) as unknown[];
  return raw
    .map(normalizeInvite)
    .filter((i): i is Invite => !!i && i.org === org)
    .map((i) => ({ ...i, state: inviteStatus(i, now) }))
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
}

/** Withdraw a pending invite. Needs the same rank as sending it. */
export async function revokeInvite(hs: HoloSphere, org: string, inviteId: string, now: () => number = Date.now): Promise<Invite> {
  const invite = await readInvite(hs, org, inviteId);
  if (!invite) throw new Error(`revokeInvite: unknown invite ${inviteId}`);
  if (invite.status !== 'pending') throw new Error(`revokeInvite: the invite is already ${invite.status}`);
  await assertMayInvite(hs, org, invite.role, invite.team, 'revokeInvite');
  const next: Invite = { ...invite, status: 'revoked', revokedAt: now() };
  await hs.put(org, INVITES_LENS, next);
  return next;
}

export interface RedeemInput {
  org: string;
  inviteId: string;
  token: string;
  /** How the invitee wants to be called (shown to the admin). */
  name?: string;
  /** The link's NIP-43 relay claim: the relay is joined with it first. */
  claim?: string | null;
  now?: () => number;
}

/**
 * The invitee's half: sign "seat my key" with the token, as this instance's
 * key. Checks the token against the invite when the invite is readable here.
 */
export async function redeemInvite(hs: HoloSphere, input: RedeemInput): Promise<InviteRedemption> {
  const pubkey = normalizePubkey(String(hs.currentPubkey ?? ''));
  if (!pubkey) throw new Error('redeemInvite: sign in first');
  const tokenPub = tokenPubkey(input?.token);
  if (!tokenPub) throw new Error('redeemInvite: the link is incomplete (no token)');
  if (input.claim) {
    const joined = await joinWithInvite(hs, { token: input.token, claim: input.claim });
    if (joined.length && joined.every((r) => !r.ok)) {
      throw new Error(`redeemInvite: the organization's relay refused the invite (${joined.map((r) => r.message).join('; ')})`);
    }
  }
  const now = (input.now ?? Date.now)();
  const invite = await readInvite(hs, input.org, input.inviteId);
  if (invite) {
    if (invite.invitePubkey !== tokenPub) throw new Error('redeemInvite: this token is not for that invite');
    const status = inviteStatus(invite, now);
    if (status !== 'pending') throw new Error(`redeemInvite: the invite is ${status}`);
  }
  const redemption: InviteRedemption = {
    id: `${input.inviteId}:${pubkey}`,
    inviteId: input.inviteId,
    pubkey,
    proof: signRedemption(input.token, input.org, input.inviteId, pubkey),
    ...(input.name?.trim() ? { name: input.name.trim() } : {}),
    at: now,
  };
  await hs.put(input.org, REDEMPTIONS_LENS, redemption);
  return redemption;
}

type PendingHost = HoloSphere & { getPending?: (holon: string, lens: string) => Promise<unknown[]> };
type StoreHost = { store?: { listEventIds(holon: string, lens: string): string[]; getEvents(holon: string, lens: string, id: string): Array<{ content: string }> } };

/**
 * Every redemption written to the organization: counted and held (a
 * not-yet-seated key's write is held). Several may share an id — anyone
 * seated can write a record under the invitee's id — so each distinct claim
 * is kept and `acceptRedemptions` seats the first one whose proof verifies.
 */
export async function readRedemptions(hs: HoloSphere, org: string): Promise<InviteRedemption[]> {
  const out = new Map<string, InviteRedemption>();
  const add = (raw: unknown) => {
    const r = raw as Partial<InviteRedemption> | null;
    if (!r || typeof r.id !== 'string' || typeof r.inviteId !== 'string' || typeof r.pubkey !== 'string' || typeof r.proof !== 'string') return;
    const k = `${r.id}|${r.pubkey.toLowerCase()}|${r.proof}`;
    if (!out.has(k)) out.set(k, { id: r.id, inviteId: r.inviteId, pubkey: r.pubkey.toLowerCase(), proof: r.proof, at: Number(r.at) || 0, ...(r.name ? { name: String(r.name) } : {}) });
  };
  for (const r of ((await hs.getAll(org, REDEMPTIONS_LENS)) ?? []) as unknown[]) add(r);
  const host = hs as PendingHost;
  if (typeof host.getPending === 'function') {
    try { for (const r of await host.getPending(org, REDEMPTIONS_LENS)) add(r); } catch { /* signing off: everything was in getAll */ }
  }
  // An enforced read shows one claim per address and prefers a seated
  // author's, so a member could hide the invitee's redemption behind a bogus
  // one written under the same id. Every author's envelope counts here: the
  // proof, not the writer, decides (whyNotRedeemable).
  const store = (hs as StoreHost).store;
  if (store && typeof store.listEventIds === 'function') {
    try {
      for (const id of store.listEventIds(org, REDEMPTIONS_LENS)) {
        for (const e of store.getEvents(org, REDEMPTIONS_LENS, id)) add(eventToItem(e));
      }
    } catch { /* a store without envelopes: the views above are all there is */ }
  }
  return [...out.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

export interface AcceptResult {
  /** Invites this pass seated and closed. */
  accepted: Invite[];
  /** Valid redemptions this key could not (fully) seat — an admin's pass will. */
  waiting: Array<{ inviteId: string; pubkey: string; reason: string }>;
}

/**
 * Seat every valid redemption this key's rank allows, and close its invite.
 * The first valid redemption of an invite wins. A team invite seats the key
 * in the team at its role and in the organization (member, or guest/viewer
 * for those roles) when it sits nowhere there yet. Safe to run again: seats
 * are idempotent and closed invites are skipped.
 */
export async function acceptRedemptions(hs: HoloSphere, org: string, now: () => number = Date.now): Promise<AcceptResult> {
  const invites = new Map((await listInvites(hs, org, now())).map((i) => [i.id, i as Invite]));
  const result: AcceptResult = { accepted: [], waiting: [] };
  const done = new Set<string>();
  for (const r of await readRedemptions(hs, org)) {
    if (done.has(r.inviteId)) continue;
    const invite = invites.get(r.inviteId);
    if (!invite || whyNotRedeemable(invite, r, now())) continue;
    const key = r.pubkey;
    try {
      if (invite.team) {
        await setTeamRole(hs, invite.team, key, invite.role);
        if (!(await seatsOf(hs, org)).has(key)) await setOrgRole(hs, org, key, orgSeatForTeamRole(invite.role));
      } else {
        await setOrgRole(hs, org, key, invite.role);
      }
    } catch (err) {
      result.waiting.push({ inviteId: invite.id, pubkey: key, reason: err instanceof Error ? err.message : String(err) });
      done.add(invite.id);
      continue;
    }
    const closed: Invite = { ...invite, status: 'accepted', acceptedBy: key, acceptedAt: now() };
    await hs.put(org, INVITES_LENS, closed);
    result.accepted.push(closed);
    done.add(invite.id);
  }
  return result;
}

/** The organization an invite link points at, for the accept page (null when it is not one). */
export async function inviteLanding(hs: HoloSphere, org: string, inviteId: string): Promise<{ organization: Organization; invite: Invite | null } | null> {
  const organization = await readOrganization(hs, org);
  if (!organization) return null;
  return { organization, invite: await readInvite(hs, org, inviteId) };
}
