// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who is a member of a tenant's relay. One answer, computed by the gateway
// and written to a state file the strfry write policy also reads:
//
//   members = bootstrap
//           ∪ the seats of the tenant's holons' signed `_members` logs
//           ∪ NIP-43 joins (a valid claim, kind 28934)
//           − NIP-43 leaves (kind 28936), until the key is seated again or
//             joins again
//
//   - bootstrap: the static list (BOOTSTRAP_FILE: the first owner, the
//     server/bot keys) plus the relay key and the tenant signer. Always in.
//   - `_members`: folded with holosphere's own rule (genesis.js
//     `chooseFounder`, then signing.js `buildTimeline` + capabilities.js), the
//     same fold every reader runs — who may found the holon, genesis,
//     as-of-time add/remove, rank-checked seats. The holons folded
//     are the ones named (MEMBER_HOLONS), else every holon whose log was
//     founded by a bootstrap key (the organization the first owner
//     founded, and its teams when they were). A member cannot widen the
//     relay by founding a holon of their own.
//   - a NIP-43 join is a bridge until the organization decides: once a key
//     that may manage members (an org admin, a team manager) removes the
//     joined key in a folded `_members` log after it joined, the join is
//     spent — offboarding a member takes their relay access with it.
//   - claims the relay minted (kind 28935) are remembered here so each is
//     used by one key only.
//
// Fail closed: before the first fold has completed only bootstrap keys and
// recorded joins are members; a missing or torn state file reads as empty.

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildTimeline } from '../../packages/holosphere/signing.js';
import { eventToItem } from '../../packages/holosphere/nostr-events.js';
import { roleSatisfies } from '../../packages/holosphere/capabilities.js';
import { chooseFounder, mayFound } from '../../packages/holosphere/genesis.js';

export const MEMBERS_LENS = '_members';
const HEX64 = /^[0-9a-f]{64}$/;
const lower = (v) => String(v ?? '').toLowerCase();
const tagOf = (e, n) => (e?.tags ?? []).find((t) => t[0] === n)?.[1];
const ORG = { edition: 'org' };

/** May a key holding `rank` hand out invites (an org admin, or a team's manager)? */
export function rankMayInvite(rank) {
  return roleSatisfies(rank, 'org.invites', ORG) || roleSatisfies(rank, 'team.members', ORG);
}

function emptyState() {
  return { v: 1, joined: {}, left: {}, claims: {}, genesis: {}, members: [] };
}

function readState(path) {
  if (!path) return emptyState();
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return {
      v: 1,
      joined: raw?.joined && typeof raw.joined === 'object' ? raw.joined : {},
      left: raw?.left && typeof raw.left === 'object' ? raw.left : {},
      claims: raw?.claims && typeof raw.claims === 'object' ? raw.claims : {},
      genesis: raw?.genesis && typeof raw.genesis === 'object' ? raw.genesis : {},
      members: Array.isArray(raw?.members) ? raw.members.map(lower).filter((k) => HEX64.test(k)) : [],
    };
  } catch {
    return emptyState();
  }
}

/**
 * @param {object} opts
 * @param {() => Set<string>} opts.bootstrap the static list (re-read by the caller as it changes)
 * @param {string} [opts.stateFile] where joins, leaves, claims and the computed members persist
 * @param {string} opts.relayPubkey the relay's own key (always a member)
 * @param {string} [opts.signerPubkey] the tenant signer (always a member)
 * @param {string[]} [opts.holons] holons whose `_members` logs seat relay members; default: founded by a bootstrap key
 * @param {string} [opts.namespace] only `_members` envelopes of this namespace (`n` tag) count
 * @param {string[]} [opts.authorities] the genesis rule's Telegram authorities (genesis.js); default none
 * @param {(diff: { added: string[], removed: string[], members: string[] }) => void} [opts.onChange]
 * @param {() => number} [opts.now] unix seconds
 */
export function createMembership({ bootstrap, stateFile, relayPubkey, signerPubkey, holons = null, namespace = null, authorities = [], onChange = null, now = () => Math.floor(Date.now() / 1000) } = {}) {
  if (!HEX64.test(lower(relayPubkey))) throw new Error('membership: the relay pubkey is required');
  const relay = lower(relayPubkey);
  const signer = HEX64.test(lower(signerPubkey)) ? lower(signerPubkey) : null;
  const named = Array.isArray(holons) && holons.length ? new Set(holons.map(String)) : null;
  const state = readState(stateFile);
  /** holon → Map(`${pubkey}:${d}` → newest envelope) */
  const envelopes = new Map();
  /** pubkey → { rank, seatAt } over the folded holons */
  let folded = new Map();
  /** pubkey → newest removal by a member manager in a folded holon (unix s) */
  let removedAt = new Map();
  let foldedOnce = false;
  let members = new Set();
  let previous = new Set(state.members);

  const staticKeys = () => {
    const out = new Set([...(bootstrap?.() ?? [])].map(lower));
    out.add(relay);
    if (signer) out.add(signer);
    return out;
  };

  function compute() {
    const out = staticKeys();
    for (const [pk, seat] of folded) {
      const leftAt = Number(state.left[pk]) || 0;
      if (!leftAt || seat.seatAt > leftAt) out.add(pk);
    }
    for (const [pk, j] of Object.entries(state.joined)) {
      const leftAt = Number(state.left[pk]) || 0;
      if (leftAt && Number(j?.at) <= leftAt) continue;
      if ((removedAt.get(pk) ?? 0) >= Number(j?.at)) continue; // offboarded after joining
      out.add(pk);
    }
    return out;
  }

  function persist() {
    if (!stateFile) return;
    const t = now();
    for (const [n, c] of Object.entries(state.claims)) if (Number(c?.exp) <= t) delete state.claims[n];
    const body = { v: 1, relay, updatedAt: t, members: [...members].sort(), joined: state.joined, left: state.left, claims: state.claims, genesis: state.genesis };
    mkdirSync(dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`);
    renameSync(tmp, stateFile);
  }

  /** Recompute, persist, and report what changed since the last report. */
  function settle() {
    members = compute();
    persist();
    const added = [...members].filter((k) => !previous.has(k)).sort();
    const removed = [...previous].filter((k) => !members.has(k)).sort();
    previous = new Set(members);
    if ((added.length || removed.length) && onChange) {
      try { onChange({ added, removed, members: [...members].sort() }); } catch (e) { console.error('membership: onChange failed:', e?.message); }
    }
    return { added, removed };
  }

  /** Take one `_members` envelope (already verified by the caller). Returns true when it is new. */
  function ingest(event) {
    if (!event || tagOf(event, 'l') !== MEMBERS_LENS) return false;
    if (namespace && tagOf(event, 'n') !== namespace) return false;
    const holon = tagOf(event, 'h');
    if (!holon) return false;
    let m = envelopes.get(holon);
    if (!m) { m = new Map(); envelopes.set(holon, m); }
    const key = `${lower(event.pubkey)}:${tagOf(event, 'd') ?? ''}`;
    const prev = m.get(key);
    if (prev && (prev.id === event.id || prev.created_at > event.created_at || (prev.created_at === event.created_at && prev.id > event.id))) return false;
    m.set(key, event);
    return true;
  }

  /**
   * Who founded a holon, as the fold counts it — holosphere's genesis rule
   * (genesis.js), the one every reader applies: a self-certifying id names
   * its founder, a pubkey holon is its own key, and any other id is pinned
   * here on first fold (persisted in the state file, so a backdated genesis
   * that arrives later never re-founds it). Within that rule this relay
   * prefers a bootstrap key's genesis, and outside MEMBER_HOLONS accepts
   * only one: a member cannot widen the relay by founding a holon.
   */
  function founderOf(holon, events, boot = staticKeys()) {
    const pinned = HEX64.test(lower(state.genesis[holon])) ? lower(state.genesis[holon]) : null;
    return chooseFounder(holon, events, {
      authorities, pinned, prefer: boot, preferOnly: !(named && named.has(holon)), decode: eventToItem,
    }).founder;
  }

  /** The founder of a holon this relay knows of (in scope or not), or null. */
  function genesisOf(holon) {
    const m = envelopes.get(holon);
    const events = m ? [...m.values()] : [];
    const founder = founderOf(holon, events);
    if (founder) return founder;
    const pinned = HEX64.test(lower(state.genesis[holon])) ? lower(state.genesis[holon]) : null;
    return chooseFounder(holon, events, { authorities, pinned, decode: eventToItem }).founder;
  }

  /** May `pubkey` found `holon` at all, under the genesis rule? */
  const mayFoundHolon = (holon, pubkey) => mayFound(holon, pubkey, { authorities });

  /** Fold every holon in scope into seats, then settle. */
  function fold() {
    const boot = staticKeys();
    const next = new Map();
    const removals = new Map();
    for (const [holon, m] of envelopes) {
      const events = [...m.values()];
      const founder = founderOf(holon, events, boot);
      if (!founder) continue;
      const tl = buildTimeline(events, founder);
      if (!tl.genesisPub) continue;
      if (named ? !named.has(holon) : !boot.has(lower(tl.genesisPub))) continue;
      if (!state.genesis[holon]) state.genesis[holon] = founder;
      // When each key was last seated here (the genesis author: its genesis).
      const seatAt = new Map();
      for (const e of events) {
        const it = eventToItem(e);
        if (!it) continue;
        const pk = it.op === 'genesis' ? lower(e.pubkey) : it.op === 'add' ? lower(it.pubkey) : null;
        if (pk && (seatAt.get(pk) ?? 0) < e.created_at) seatAt.set(pk, e.created_at);
        // A removal by a key that may manage members at that instant.
        if (it.op === 'remove' && HEX64.test(lower(it.pubkey)) && rankMayInvite(tl.rankAt(e.pubkey, e.created_at))) {
          const r = lower(it.pubkey);
          if ((removals.get(r) ?? 0) < e.created_at) removals.set(r, e.created_at);
        }
      }
      const seated = new Map(tl.currentRanks());
      seated.set(tl.genesisPub, 'owner');
      for (const [pk, rank] of seated) {
        const k = lower(pk);
        const cur = next.get(k);
        const at = seatAt.get(k) ?? 0;
        if (!cur) next.set(k, { ranks: [rank], seatAt: at });
        else { cur.ranks.push(rank); cur.seatAt = Math.max(cur.seatAt, at); }
      }
    }
    folded = next;
    removedAt = removals;
    foldedOnce = true;
    return settle();
  }

  // Fail closed until the first fold: bootstrap + recorded joins only.
  members = compute();
  persist();

  return {
    relay,
    signer,
    ingest,
    fold,
    /** Has a `_members` fold completed since start? */
    ready: () => foldedOnce,
    /** The current member set (a copy). */
    allow: () => new Set(members),
    isMember: (pk) => members.has(lower(pk)),
    isBootstrap: (pk) => staticKeys().has(lower(pk)),
    /** The founder (genesis author) the fold counts for `holon`, or null. */
    genesisOf,
    /** May this key found this holon at all (genesis.js)? */
    mayFound: mayFoundHolon,
    /** The ranks a key holds across the folded holons. */
    ranksOf: (pk) => [...(folded.get(lower(pk))?.ranks ?? [])],
    /** May this key ask the relay for claims (kind 28935)? */
    mayInvite: (pk) => members.has(lower(pk)) && (folded.get(lower(pk))?.ranks ?? []).some(rankMayInvite),
    /** Remember a minted claim. */
    recordClaim(nonce, { by, to = null, exp }) {
      state.claims[nonce] = { by: lower(by), to: to ? lower(to) : null, exp: Number(exp) };
      persist();
    },
    /** A minted claim's record (`{ by, to, exp, usedBy? }`), or null when this relay did not mint it (or it lapsed). */
    claim: (nonce) => state.claims[nonce] ?? null,
    /** Seat a key through a claim. */
    join(pk, nonce) {
      const k = lower(pk);
      state.joined[k] = { at: now(), claim: nonce };
      delete state.left[k];
      if (state.claims[nonce]) state.claims[nonce].usedBy = k;
      return settle();
    },
    /** Revoke a key's access at its own request. */
    leave(pk) {
      const k = lower(pk);
      delete state.joined[k];
      state.left[k] = now();
      return settle();
    },
    /** Re-read the bootstrap list etc. and settle (call when the bootstrap file changes). */
    refresh: () => settle(),
  };
}
