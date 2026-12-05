// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Signing layer for HoloSphere.
//
//   sign-on-write   every put/delete becomes a signed NIP-01 event (kind
//                   30078) — the same event the store keeps and the relay
//                   transport publishes; nothing is signed twice.
//   shadow          classify what a lens read would drop under enforce,
//                   without changing output (measurement only).
//   enforce         AUTHORIZED READ — reads collapse to the latest claim from
//                   a key that was authorized at the claim's signing time;
//                   everything else is `pending`. Authority is either the
//                   reader's federation read-list (default) or the holon's
//                   signed `_members` log (genesis + ambassador-gated add/remove,
//                   as-of-time).
//
// The signer is network-free: envelopes are read from the store's `events`
// table, which the store verified on apply. See SIGNING.md.

import { buildEvent, eventTemplate, eventToItem, getPublicKey, HOLOSPHERE_KIND } from './nostr-events.js';
import { assertRemoteSigner, signRemote } from './remote-signer.js';
import { isHologram } from './hologram.js';
import { isLocked } from './store/sealed.js';
import { GLOBAL_HOLON } from './store/address.js';
import { hasClock, foldClaims, clockAddress } from './store/clock.js';
import { GUARDED_SETTINGS_FIELDS, GUARDED_LENSES, HOLON_OWNED_GLOBAL_TABLES, ROLES, maySeat, seatRank, strongerRole } from './capabilities.js';
import { admitMembersLog } from './genesis.js';

const MEMBERSHIP_LENS = '_members'; // signed membership log lens

const normHolon = (h) => (h === null || h === undefined || h === '' ? null : h);
const wireHolon = (h) => (normHolon(h) === null ? GLOBAL_HOLON : String(h));

function freshReport() {
  return {
    reads: 0, items: 0, accounted: 0, wouldDrop: 0,
    unsigned: 0, invalidSig: 0, mismatch: 0, unauthorized: 0,
    byPubkey: {},
  };
}

/**
 * Fold a set of signed membership events into an as-of-time authorization
 * oracle. Genesis is the trust anchor (pinned, or the earliest `genesis`
 * event). Readers never hand this raw relay data: `admitMembersLog`
 * (genesis.js) first drops every genesis by a key the holon id does not let
 * found the holon, and every genesis but the pinned founder's. An add/remove op only takes effect if its author was an
 * ambassador at that point in the fold. Revocation is as-of-time: a data event signed
 * before a key was removed stays authorized.
 *
 * A date is the signer's own word, though, so the log is chained (SIGNING.md
 * "The chained log"): an op names what its writer had in front of it, and
 * what a removed or demoted key dates before the op that severed it counts
 * only if that op had it behind it. Nobody changes the founder's seat but
 * the founder.
 *
 * The anchor itself is not as-of-time: the genesis key speaks for the holon
 * at EVERY instant, including before it wrote the genesis. A log founded
 * late (a bot that minted its key long before it founded a personal holon's
 * log) would otherwise disown the founder's own history on every enforcing
 * read. Ops stay time-gated: nobody else counts before genesis.
 */
export function buildTimeline(events, pinnedGenesis) {
  // `eventToItem` on purpose: this only ever folds `_members` envelopes, an
  // internal log that is always the kind-30078 envelope and can never be
  // carried on a standard kind.
  const parsed = events
    .map((e) => ({ author: e.pubkey, at: e.created_at, id: e.id, ...(eventToItem(e) || {}), eid: e.id, prev: prevRefs(e) }))
    .filter((x) => x.op);

  const byTime = (a, b) => (a.at - b.at) || (a.id < b.id ? -1 : 1);
  const genesisCandidates = parsed
    .filter((x) => x.op === 'genesis' && (!pinnedGenesis || x.author === pinnedGenesis))
    .sort(byTime);
  const genesis = genesisCandidates[0] || null;
  const ops = parsed.filter((x) => x.op === 'add' || x.op === 'remove').sort(byTime);
  ops.forEach((o, i) => { o.order = i; });

  // ---- the chain ----------------------------------------------------------
  // An op names what its writer had in front of it (`prev`), and a removal or
  // a demotion the lenses it looked through (`seen`). A timestamp is the
  // signer's own word, so "this key was an admin then" proves nothing about
  // an op that shows up later: what a severed key signed counts only if the
  // op that severed it had it behind it.
  const byEid = new Map(parsed.map((o) => [o.eid, o]));
  /** Everything an op has behind it: its `prev`, and theirs. Ids it names that this log does not hold stay in the set. */
  const behind = (o) => {
    if (o.behind) return o.behind;
    const seen = new Set();
    const queue = [...o.prev];
    while (queue.length) {
      const id = queue.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      const parent = byEid.get(id);
      if (parent) queue.push(...parent.prev);
    }
    o.behind = seen;
    return seen;
  };
  const looked = (o, lens) => o.prev.length > 0 && Array.isArray(o.seen) && o.seen.includes(lens);

  /**
   * One pass over the ops in (time, id) order, without the ones in `skip`.
   * With `probe`, stops at that op and reports whether it would take effect
   * as a removal or a demotion (`stands`) and how senior its author is.
   */
  function run(t, skip, probe) {
    const roles = new Map();
    const ranks = new Map();
    const seatedBy = new Map();
    const seatOrder = new Map();
    const severed = [];
    const out = { roles, ranks, seatedBy, severed };
    if (!genesis || genesis.at > t) return out;
    roles.set(genesis.author, 'admin');
    ranks.set(genesis.author, 'owner');
    for (const op of ops) {
      if (op.at > t) break;
      if (!op.pubkey) continue;
      const probed = probe === op;
      if (!probed && skip && skip.has(op.eid)) continue;
      // The genesis key is the anchor at every instant — as the author of an
      // op too, whatever anyone wrote about its seat.
      const founderAuthor = op.author === genesis.author;
      const authorRank = founderAuthor ? 'owner' : ranks.get(op.author);
      const coarse = op.op === 'add' ? (op.role === 'admin' ? 'admin' : 'member') : null;
      const rank = op.op === 'add' ? seatRank(op.rank, coarse) : null;
      const founderTarget = op.pubkey === genesis.author;
      const targetRank = founderTarget ? null : ranks.get(op.pubkey);
      // Nobody but the founder changes the founder's seat: not an admin, not
      // another owner. The founder leaves by their own op, or not at all.
      const allowed = founderTarget ? founderAuthor : maySeat(authorRank, targetRank, rank);
      const severs = allowed && !founderTarget
        && (op.op === 'remove' || (targetRank !== undefined && targetRank !== rank && strongerRole(targetRank, rank) === targetRank));
      if (probed) {
        return { ...out, stands: severs, rank: authorRank, seat: founderAuthor ? -1 : seatOrder.get(op.author) };
      }
      if (!allowed) continue;
      if (severs && op.prev.length) severed.push(op);
      if (op.op === 'add') {
        roles.set(op.pubkey, coarse); ranks.set(op.pubkey, rank);
        if (!founderTarget) { seatedBy.set(op.pubkey, op.author); seatOrder.set(op.pubkey, op.order); }
      } else {
        roles.delete(op.pubkey); ranks.delete(op.pubkey); seatedBy.delete(op.pubkey); seatOrder.delete(op.pubkey);
      }
    }
    return out;
  }

  /**
   * The ops that are void: signed by a key some removal (or demotion) that
   * looked through the log severed, dated before it, and not behind it.
   *
   * Two keys can each sever the other without having seen the other's op —
   * honestly (both offline) or not (a removed key pretending it never saw
   * its removal). Nothing in the log tells the two apart, so seniority
   * decides: the stronger rank, then the earlier seat. The senior's op is
   * judged first, as if what it did not see were not there; once it stands
   * the junior cannot void it. The founder is senior to everyone.
   */
  let voidOps = null;
  function voided() {
    if (voidOps) return voidOps;
    voidOps = new Set();
    if (!genesis) return voidOps;
    const byAuthor = new Map();
    for (const o of ops) { if (!byAuthor.has(o.author)) byAuthor.set(o.author, []); byAuthor.get(o.author).push(o); }
    // Every op that looked through the log is a candidate, also one with
    // nothing to void: once it stands, a junior's op cannot void IT.
    const candidates = [];
    let any = false;
    for (const r of ops) {
      if (!r.pubkey || r.pubkey === genesis.author || !looked(r, MEMBERSHIP_LENS)) continue;
      const cut = (byAuthor.get(r.pubkey) || []).filter((o) => o !== r && o.order < r.order && !behind(r).has(o.eid));
      candidates.push({ op: r, cut });
      if (cut.length) any = true;
    }
    if (!any) return voidOps;   // the usual log: every removal had the removed key's ops behind it
    const assumed = new Set(candidates.flatMap((c) => c.cut.map((o) => o.eid)));
    const strength = (rank) => { const i = ROLES.indexOf(rank); return i < 0 ? ROLES.length : i; };
    for (const c of candidates) {
      const p = run(c.op.at, assumed, c.op);
      c.rank = strength(p.rank);
      c.seat = p.seat === undefined ? Number.MAX_SAFE_INTEGER : p.seat;
    }
    candidates.sort((x, y) => (x.rank - y.rank) || (x.seat - y.seat) || (x.op.author < y.op.author ? -1 : x.op.author > y.op.author ? 1 : 0) || (x.op.order - y.op.order));
    const standing = new Set();
    for (const c of candidates) {
      if (voidOps.has(c.op.eid)) continue;
      const cut = c.cut.filter((o) => !standing.has(o.eid));
      const world = new Set(voidOps);
      for (const o of cut) world.add(o.eid);
      if (!run(c.op.at, world, c.op).stands) continue;
      standing.add(c.op.eid);
      for (const o of cut) voidOps.add(o.eid);
    }
    return voidOps;
  }

  // Two views of one fold: `roles` is the coarse wire role every reader has
  // always folded (admin | member); `ranks` the finer RBAC role an op may
  // carry (see capabilities.js — an owner, a team's manager, a guest…).
  const foldAt = (t) => run(t, voided());
  const stateAt = (t) => foldAt(t).roles;

  const isAnchor = (pub) => !!genesis && pub === genesis.author;
  let severing = null;

  return {
    genesisPub: genesis ? genesis.author : null,
    /** The event id of the genesis the fold anchors on (what a first chained op names). */
    genesisId: genesis ? genesis.eid : null,
    isAuthorizedAt: (pub, t) => { if (isAnchor(pub)) return true; const r = stateAt(t).get(pub); return r === 'admin' || r === 'member'; },
    roleAt: (pub, t) => (isAnchor(pub) ? 'admin' : stateAt(t).get(pub) || null),
    /** The fine RBAC role (owner … viewer) held at `t`; null when not seated. The genesis key is the owner. */
    rankAt: (pub, t) => (isAnchor(pub) ? 'owner' : foldAt(t).ranks.get(pub) || null),
    currentMembers: () => stateAt(Number.MAX_SAFE_INTEGER),
    /** Map(pubkey → rank) of everyone seated now. */
    currentRanks: () => foldAt(Number.MAX_SAFE_INTEGER).ranks,
    /** Map(pubkey → the key whose add seats it now). The founder is seated by nobody. */
    seatedBy: () => foldAt(Number.MAX_SAFE_INTEGER).seatedBy,
    /**
     * Is a record `pub` signed in `lens`, dated `at`, void? It is when a
     * removal or demotion of `pub` that looked through that lens stands, is
     * dated at or after it, and does not have the record (`id`, its event
     * id) behind it. Only asked about admin-only records (guarded settings,
     * guarded lenses, the federation record): those are the ones a removal
     * names. A plain record is judged by the key's seat at its date alone.
     */
    voids: (pub, at, id, lens) => {
      if (!genesis || isAnchor(pub)) return false;
      if (!severing) severing = foldAt(Number.MAX_SAFE_INTEGER).severed;
      return severing.some((r) => r.pubkey === pub && at <= r.at && looked(r, lens) && !behind(r).has(id));
    },
  };
}

/** The ids an event names as what its writer had in front of it (`e` tags marked `prev`). */
function prevRefs(event) {
  const out = [];
  for (const t of event?.tags || []) if (t[0] === 'e' && t[3] === 'prev' && typeof t[1] === 'string') out.push(t[1]);
  return out;
}


/** The lens a holon's settings record lives in. */
export const SETTINGS_LENS = 'settings';

export { GUARDED_SETTINGS_FIELDS, GUARDED_LENSES } from './capabilities.js';

/** Is `lens` one whose records are an admin's whole (capabilities.js)? */
export const isGuardedLens = (lens) => GUARDED_LENSES.includes(String(lens));

/** Newest first, ties by larger id (the store's LWW tie-break). */
const newestFirst = (a, b) => (b.created_at - a.created_at) || (a.id < b.id ? 1 : -1);

export function createSigner({
  privateKey, remote = null, kind = HOLOSPHERE_KIND, verbose = false,
  shadow = false, enforce = false, perActorLenses = [], authority = null, vouch = null,
} = {}) {
  // `remote`: a remote signer (remote-signer.js, e.g. NIP-46). Its signatures
  // arrive asynchronously, so `signEnvelope` returns a Promise in that mode.
  if (remote) assertRemoteSigner(remote);
  else if (!privateKey) throw new Error('createSigner: a privateKey is required');
  const pubkey = remote ? remote.pubkey : getPublicKey(privateKey);
  // enforce modes:
  //   'federation' (default for truthy enforce) — read only keys in your
  //      federation list (holo._allowedAuthors) plus your own key. Reader-scoped,
  //      current-list (Nostr follow model).
  //   'membership' — holon-scoped authority via the signed `_members` log
  //      (genesis + ambassador add/remove, as-of-time). Opt-in.
  //   'authority' — holon-scoped authority decided by the `authority(holo,
  //      holon)` hook: it returns an `(pubkey, created_at) => boolean`
  //      predicate, or null when nothing signed says who speaks for the
  //      holon — such a holon reads unenforced (every claim, as before).
  //      This is how an app plugs its own rule (a founded log, else a
  //      bootstrap from the holon's own signed records) into every read.
  //   vouch — `vouch(holo, ctx)` may accept a claim whose author is NOT
  //      seated when something else speaks for it. Only POINTERS (holograms)
  //      and federated copies are ever put to it: a pointer carries no
  //      content of its own, so the question is not "who wrote it" but "does
  //      its target name this holon" / "does its source stand behind it".
  //      Tombstones from unseated keys are never vouched: an unseated author
  //      can retract their own pointer (the store keeps one claim per author
  //      per address) but never remove another author's.
  const enforceMode = enforce === 'membership' ? 'membership'
    : enforce === 'authority' ? 'authority'
    : (enforce ? 'federation' : false);
  if (enforceMode === 'authority' && typeof authority !== 'function') {
    throw new Error("createSigner: enforce 'authority' needs an authority(holo, holon) hook");
  }
  const report = freshReport();
  const perActor = new Set(perActorLenses); // lenses read as per-author aggregates
  const vlog = (...a) => { if (verbose) console.log('[signing]', ...a); };

  // --- envelope reads (the store's events table) -----------------------------
  const envelopes = (holo, holon, lens, id) => holo.store.getEvents(normHolon(holon), lens, String(id));
  /**
   * What an envelope claims AT one address, decoded through the store's wire.
   *
   * Not `eventToItem`: that reads the event's content as the item, which is
   * only true of the kind-30078 envelope. A lens carried on a standard kind
   * keeps its fields somewhere else entirely, and every item on such a lens
   * would otherwise read as unaccounted here — pending under enforce, and a
   * mismatch under shadow. One event can also claim several addresses (a
   * NIP-09 kind 5), so the claim for THIS id is the one that matters.
   */
  const claimAt = (holo, event, lens, id) => {
    const claims = holo.store?.wire?.decode?.(event);
    if (!claims) return eventToItem(event);
    const want = String(id);
    const hit = claims.find((c) => String(c.id) === want && String(c.lens) === String(lens));
    return hit ? hit.item : null;
  };
  const lensIds = (holo, holon, lens) => holo.store.listEventIds(normHolon(holon), lens);
  /**
   * Is the plain read's value at this id the resolution of THIS pointer
   * claim? Only when `event` is the store's current record there: whoever
   * wrote last wins the plain record, so the plain value may come from any
   * key's newer event — and a `_hologram` stamp on it proves nothing, a
   * stranger can write one into a plain record.
   */
  const plainReadIsOf = (holo, holon, lens, id, event, claim, rawItem) => {
    if (!rawItem || !event || rawItem._hologram?.soul !== claim?.soul) return false;
    try { return holo.store.get(normHolon(holon), lens, String(id))?.eventId === event.id; } catch { return false; }
  };

  /**
   * The current value of an address from its counted envelopes (newest
   * first): the newest claim, or — once any of them carries a field clock —
   * their field-by-field fold (store/clock.js), so a counted author's stale
   * copy only wins the fields they changed. Vouched pointers and copies stand
   * for something else entirely and never take part in a fold.
   */
  const currentClaim = (holo, holon, events, lens, id, vouched = null) => {
    const newest = claimAt(holo, events[0], lens, id);
    if (!newest || (vouched && vouched.has(events[0].id)) || isHologram(newest)) return newest;
    const claims = [];
    for (const e of events) {
      if (vouched && vouched.has(e.id)) continue;
      const item = claimAt(holo, e, lens, id);
      if (item) claims.push({ item, created_at: e.created_at, eventId: e.id });
    }
    return claims.some((c) => hasClock(c.item)) ? foldClaims(claims, clockAddress(normHolon(holon), lens, id)) : newest;
  };

  async function resolveMembership(holo, holon) {
    const events = [];
    for (const id of lensIds(holo, holon, MEMBERSHIP_LENS)) events.push(...envelopes(holo, holon, MEMBERSHIP_LENS, id));
    // The genesis rule (genesis.js): only the founder the id and this
    // reader's pin allow anchors the fold.
    const admitted = admitMembersLog(holo.store, wireHolon(holon), events);
    return buildTimeline(admitted.events, admitted.founder ?? undefined);
  }

  // Authorization predicate for the active mode: federation read-list (default)
  // or the holon membership log. `(pubkey, created_at) -> boolean`.
  async function authPredicate(holo, holon) {
    if (enforceMode === 'authority') {
      let p = null;
      try { p = await authority(holo, holon); } catch (e) { vlog('authority hook failed:', e?.message); p = null; }
      return typeof p === 'function' ? p : null;   // null = nobody defined: unenforced
    }
    if (enforceMode === 'membership') {
      const tl = await resolveMembership(holo, holon);
      const p = (pub, at) => tl.isAuthorizedAt(pub, at);
      p.roleAt = (pub, at) => tl.roleAt(pub, at);
      p.rankAt = (pub, at) => tl.rankAt(pub, at);
      p.voids = (pub, at, id, lens) => tl.voids(pub, at, id, lens);
      return p;
    }
    const readKeys = new Set(holo._allowedAuthors || []);
    readKeys.add(pubkey);
    return (pub) => readKeys.has(pub);
  }

  /**
   * The resolved value a vouched claim stands for, or null when nothing
   * vouches. `rawItem` is the plain read's resolution of this id when it has
   * one (saves resolving the same pointer twice).
   */
  async function vouchedValue(holo, holon, lens, id, event, rawItem) {
    if (typeof vouch !== 'function') return null;
    const claim = claimAt(holo, event, lens, id);
    if (!claim || claim._deleted || isLocked(claim)) return null;
    const pointer = isHologram(claim);
    if (!pointer && !claim._federation) return null;
    let resolved = claim;
    if (pointer) {
      if (plainReadIsOf(holo, holon, lens, id, event, claim, rawItem)) resolved = rawItem;
      else {
        try {
          const res = await holo.resolveHologramDetailed(claim, { followHolograms: true });
          resolved = res.status === 'resolved' ? res.data : null;
        } catch { resolved = null; }
      }
      if (!resolved) return null;   // an unresolved pointer vouches for nothing
    }
    let ok = false;
    try {
      ok = !!(await vouch(holo, {
        holon: wireHolon(holon), lens, id: String(id), claim,
        author: event.pubkey, createdAt: event.created_at, resolved,
      }));
    } catch (e) { vlog('vouch hook failed:', e?.message); }
    return ok ? resolved : null;
  }

  /**
   * Did an admin sign this envelope, as far as anyone can tell? The key was
   * an admin at the envelope's own date — and that date is the signer's
   * word, so a key removed or demoted since must also have had this very
   * envelope in front of the op that severed it (`voids`, see
   * buildTimeline): otherwise a removed admin dates a payout address the
   * day before its removal. Asked of admin-only records only.
   */
  const adminSigned = (isAuth, e, lens) => isAuth.roleAt(e.pubkey, e.created_at) === 'admin'
    && !(typeof isAuth.voids === 'function' && isAuth.voids(e.pubkey, e.created_at, e.id, String(lens)));

  /**
   * Does an envelope count for a record of a GUARDED lens? Only a plain
   * record (or tombstone) signed by a key that was an admin at the
   * envelope's own time. A pointer or a federated copy stands for something
   * written elsewhere, so not even an admin's counts here. The key must be
   * one the authority accepts AND, when it knows roles, an admin then: a
   * role the authority names for a key it does not accept never counts. An
   * authority that knows no roles falls back to the keys it accepts.
   */
  const guardAdmits = (holo, e, lens, id, isAuth) => {
    if (!isAuth(e.pubkey, e.created_at)) return false;
    if (typeof isAuth.roleAt === 'function' && !adminSigned(isAuth, e, lens)) return false;
    const claim = claimAt(holo, e, lens, id);
    return !!claim && !isHologram(claim) && !claim._federation;
  };

  /**
   * The claims that count at one address, newest first: seated authors'
   * envelopes plus vouched pointers/copies. `resolved` maps a vouched
   * event's id to the value it stands for. A GUARDED lens counts only its
   * admins' plain claims, and nothing is ever vouched for it.
   */
  async function countedEvents(holo, holon, lens, id, isAuth, rawItem) {
    const events = [], resolved = new Map();
    const guarded = isGuardedLens(lens);
    for (const e of envelopes(holo, holon, lens, id)) {
      if (guarded) { if (guardAdmits(holo, e, lens, id, isAuth)) events.push(e); continue; }
      if (isAuth(e.pubkey, e.created_at)) { events.push(e); continue; }
      const value = await vouchedValue(holo, holon, lens, id, e, rawItem);
      if (value) { events.push(e); resolved.set(e.id, value); }
    }
    return { events: events.sort(newestFirst), resolved };
  }

  /** Tombstone handling for an authorized claim. Pointer claims are returned
   *  as pointers: the INSTANCE resolves them (get/subscribe thread the cycle
   *  guard through the resolver; getAll already resolved them). */
  function materialize(item, { includeDeleted = false } = {}) {
    if (!item) return null;
    if (item._deleted && !includeDeleted) return null;
    if (isLocked(item)) return null;   // sealed, no key: neither shown nor pending
    return item;
  }

  /**
   * A counted record as the capability table lets it stand. `events` are
   * the counted envelopes at this address, newest first.
   *
   *   GUARDED_LENSES  the record is an ambassador's WHOLE. countedEvents
   *                   already kept only ambassadors' plain claims (no member,
   *                   no vouched pointer or copy), so whatever they fold to
   *                   stands, and with none the record is pending, never shown.
   *   settings        the guarded fields come from ambassadors' envelopes; a
   *                   field no ambassador ever wrote is dropped, and every
   *                   other field is the newest counted writer's.
   *
   * Other lenses, and settings under an authority that knows no roles, pass
   * through untouched.
   */
  function guardRecord(holo, holon, lens, id, item, events, isAuth) {
    if (isGuardedLens(lens)) return item;
    if (lens !== SETTINGS_LENS || !item || typeof item !== 'object' || typeof isAuth?.roleAt !== 'function') return item;
    const out = { ...item };
    for (const field of GUARDED_SETTINGS_FIELDS) {
      let found = false;
      for (const e of events) {
        if (!adminSigned(isAuth, e, SETTINGS_LENS)) continue;
        const claim = claimAt(holo, e, lens, id);
        if (!claim || claim._deleted || claim[field] === undefined) continue;
        out[field] = claim[field];
        found = true;
        break;
      }
      if (!found) delete out[field];
    }
    return out;
  }

  /**
   * What a `_members` op names as being in front of its writer (`e` tags
   * marked `prev`): the heads of the log's chain — the genesis while nothing
   * is chained yet — and, for an op that says it looked (`seen`: a removal,
   * a re-seat), every op and admin-only record its target signed that the
   * chain does not already have behind it. Readers void what the target
   * dates before the op and the op does not name (buildTimeline).
   */
  function chainRefs(holo, holon, op) {
    const raw = [];
    for (const id of lensIds(holo, holon, MEMBERSHIP_LENS)) raw.push(...envelopes(holo, holon, MEMBERSHIP_LENS, id));
    const admitted = admitMembersLog(holo.store, wireHolon(holon), raw);
    const genesisId = buildTimeline(admitted.events, admitted.founder ?? undefined).genesisId;
    if (!genesisId) return [];                       // nothing founded: nothing to chain to
    const prevOf = new Map(admitted.events.map((e) => [e.id, prevRefs(e)]));
    const named = new Set();
    for (const prev of prevOf.values()) for (const id of prev) named.add(id);
    const refs = admitted.events.filter((e) => prevOf.get(e.id).length && !named.has(e.id)).map((e) => e.id);
    if (!refs.length) refs.push(genesisId);
    const looked = Array.isArray(op.seen) ? op.seen : [];
    const target = op.pubkey ? String(op.pubkey).toLowerCase() : null;
    if (!target || !looked.length) return refs;

    const behind = new Set();
    const queue = [...refs];
    while (queue.length) {
      const id = queue.pop();
      if (behind.has(id)) continue;
      behind.add(id);
      queue.push(...(prevOf.get(id) || []));
    }
    const name = (events) => {
      for (const e of events) {
        if (String(e.pubkey).toLowerCase() !== target || behind.has(e.id)) continue;
        behind.add(e.id);
        refs.push(e.id);
      }
    };
    if (looked.includes(MEMBERSHIP_LENS)) name(raw);
    for (const lens of looked) {
      if (lens === MEMBERSHIP_LENS) continue;
      if (HOLON_OWNED_GLOBAL_TABLES.includes(lens)) { name(envelopes(holo, null, lens, String(holon))); continue; }
      for (const id of lensIds(holo, holon, lens)) name(envelopes(holo, holon, lens, id));
    }
    return refs;
  }

  function build(holo, holon, lens, item, at, content, refs = []) {
    const h = normHolon(holon);
    const params = {
      holon: wireHolon(holon), lens, item, kind, content,
      created_at: at ?? holo.store.nextCreatedAt(h, lens, String(item.id)),
      // `n` scopes events to one app namespace on a shared relay.
      extraTags: [['n', holo.appname], ...refs.map((id) => ['e', id, '', 'prev'])],
    };
    if (remote) return signRemote(remote, eventTemplate(params));
    return buildEvent({ ...params, sk: privateKey });
  }

  const signer = {
    pubkey,
    shadow,
    enforce: enforceMode,
    verbose,
    /** Relays are owned by the transport now; kept for API compatibility. */
    get relays() { return []; },
    setRelays() {},
    addRelay() {},
    getReport() { return { ...report, byPubkey: { ...report.byPubkey } }; },
    resetReport() { Object.assign(report, freshReport()); },
    /**
     * Pin a holon's founder in this reader's store (genesis.js). Only an
     * `open`-class holon takes a pin; for the others the id decides.
     */
    pinGenesis(holo, holon, pub) { holo?.store?.setGenesisPin?.(wireHolon(holon), String(pub).toLowerCase()); },
    resolveMembership,

    /**
     * Build the signed event for a write. The caller applies and publishes
     * it. `content` overrides the payload string (a sealed envelope carries
     * ciphertext in place of the item JSON).
     */
    signEnvelope(holo, holon, lens, item, { content } = {}) {
      if (!item || item.id === undefined || item.id === null) return null;
      return build(holo, holon, lens, item, undefined, content);
    },

    /** Build, apply to the store and publish a signed event (membership ops). */
    async signAndStore(holo, holon, lens, item, { at, publish = true } = {}) {
      const refs = lens === MEMBERSHIP_LENS && (item.op === 'add' || item.op === 'remove') ? chainRefs(holo, holon, item) : [];
      const event = await build(holo, holon, lens, item, at, undefined, refs);
      holo.store.apply(event, { origin: 'local' });
      let published = 0;
      if (publish && holo._relayTransport) {
        try {
          holo._relayTransport.publishWrite(normHolon(holon), lens, item, { key: String(item.id), signedEvent: event, skipProjections: true });
          published = holo._relayTransport.relays.length;
        } catch (e) { vlog('publish failed:', e?.message); }
      }
      return { id: event.id, published };
    },

    /** Back-compat alias for the old sign-on-write hook. */
    async onWrite(holo, holon, lens, item) { return signer.signEnvelope(holo, holon, lens, item); },

    /** Signed delete: a signed tombstone event (the caller applies + publishes it). */
    async onDelete(holo, holon, lens, key) {
      if (!key) return null;
      return signer.signEnvelope(holo, holon, lens, { id: String(key), _deleted: true });
    },

    /**
     * AUTHORIZED READ: collapse each item to the latest claim from a key that
     * was authorized at signing time. Returns { items, pending } and updates the
     * report. The membership lens itself is never enforced (would be circular).
     * `rawItems` are what the plain read produced (pointers already resolved);
     * an authorized claim that is a pointer takes that resolved value.
     */
    async authorizedView(holo, holon, lens, rawItems, opts = {}) {
      if (lens === MEMBERSHIP_LENS) return { items: rawItems, pending: [] };
      const isAuth = await authPredicate(holo, holon);
      if (!isAuth) return { items: rawItems || [], pending: [] };   // no authority defined for this holon
      report.reads++;
      const items = [], pending = [];
      // Enumerate from the SIGNED claims (so raw-store tampering can't change
      // the view), unioned with raw-only ids (unsigned writes) so those still
      // surface as pending.
      const rawById = new Map((rawItems || []).filter((r) => r && r.id != null).map((r) => [String(r.id), r]));
      const ids = new Set(lensIds(holo, holon, lens));
      for (const k of rawById.keys()) ids.add(k);
      for (const id of ids) {
        const events = envelopes(holo, holon, lens, id);
        report.items++;
        const { events: authorized, resolved } = await countedEvents(holo, holon, lens, id, isAuth, rawById.get(id));
        if (authorized.length) {
          const claim = currentClaim(holo, holon, authorized, lens, id, resolved);
          if (claim && claim._deleted && !opts.includeDeleted) {
            // authorized SIGNED delete — omit from the view (not pending)
            continue;
          }
          if (isLocked(claim)) continue;   // sealed, no key: neither shown nor pending
          let item = claim;
          if (resolved.has(authorized[0].id)) {
            // A vouched pointer: the value it was vouched for.
            item = resolved.get(authorized[0].id);
          } else if (isHologram(claim) && !claim._deleted) {
            // A pointer claim: take the plain read's value when that IS the
            // resolution of this claim, otherwise resolve it now.
            item = plainReadIsOf(holo, holon, lens, id, authorized[0], claim, rawById.get(id)) ? rawById.get(id) : null;
            if (!item) {
              try {
                const res = await holo.resolveHologramDetailed(claim, { followHolograms: true });
                item = res.status === 'resolved' ? res.data : null;
              } catch { item = null; }
            }
          }
          if (!item) continue; // an unresolved pointer is neither shown nor pending
          items.push(guardRecord(holo, holon, lens, id, item, authorized, isAuth));
          report.accounted++;
          report.byPubkey[authorized[0].pubkey] = (report.byPubkey[authorized[0].pubkey] || 0) + 1;
        } else {
          pending.push(rawById.get(id) || { id });
          report.wouldDrop++;
          if (events.length) report.unauthorized++;
          else report.unsigned++;
        }
      }
      return { items, pending };
    },

    /** Resolve a single item id to its authorized value (or null), honoring deletes. */
    async resolveItem(holo, holon, lens, key, opts = {}) {
      const isAuth = await authPredicate(holo, holon);
      if (!isAuth) return undefined;   // no authority defined: the caller keeps its plain read
      const { events, resolved } = await countedEvents(holo, holon, lens, key, isAuth);
      if (!events.length) return null;
      const item = materialize(currentClaim(holo, holon, events, lens, key, resolved), opts);
      return guardRecord(holo, holon, lens, key, item, events, isAuth);
    },

    /**
     * A GLOBAL record owned by a holon — the `federation` table is keyed by
     * the holon it describes — resolved to the newest claim by an AMBASSADOR of
     * that holon (an accepted key when the authority knows no roles).
     * `undefined` when nobody speaks for the holon (the caller keeps its
     * plain read), null when no ambassador ever wrote one, or the newest is a
     * tombstone.
     */
    async resolveOwned(holo, owner, lens, id, { role = 'admin' } = {}) {
      const isAuth = await authPredicate(holo, owner);
      if (!isAuth) return undefined;
      const admits = role === 'admin' && typeof isAuth.roleAt === 'function'
        ? (e) => adminSigned(isAuth, e, lens)
        : (e) => isAuth(e.pubkey, e.created_at);
      const events = envelopes(holo, null, lens, id).filter(admits).sort(newestFirst);
      if (!events.length) return null;
      return materialize(currentClaim(holo, null, events, lens, id));
    },

    /**
     * Per-author aggregate. For each subject (item id) in a lens, return each
     * trusted author's LATEST signed record. The signer IS the owner of their
     * record, so nobody can forge another's. Results are filtered by your
     * read-list and carry `_owner` (the signing key) and `_subject` (the item
     * id). This is how collaborative state — participation, reactions, votes,
     * RSVPs — stays signed and filterable without a shared mutable list.
     */
    async aggregate(holo, holon, lens, subject = null) {
      const isAuth = (await authPredicate(holo, holon)) || (() => true);
      const subjects = subject != null ? [String(subject)] : lensIds(holo, holon, lens);
      const out = [];
      for (const subj of subjects) {
        // The store keeps each author's latest claim per address already.
        const events = envelopes(holo, holon, lens, subj).filter((e) => isAuth(e.pubkey, e.created_at));
        for (const e of events) {
          const item = claimAt(holo, e, lens, subj);
          if (item && !item._deleted && !isLocked(item)) out.push({ ...item, _owner: e.pubkey, _subject: subj }); // signed delete drops the actor
        }
      }
      return out;
    },

    isPerActor: (lens) => perActor.has(lens),
    addPerActorLens: (lens) => perActor.add(lens),
    getPerActorLenses: () => Array.from(perActor),

    /**
     * Shadow verification: classify items against their signed claims (signed
     * vs not), without filtering. Measurement only.
     */
    async shadowCheck(holo, holon, lens, items) {
      const call = { items: 0, accounted: 0, wouldDrop: 0, unsigned: 0, invalidSig: 0, mismatch: 0 };
      if (!Array.isArray(items) || !items.length) return call;
      report.reads++;
      for (const item of items) {
        if (!item || !item.id) continue;
        call.items++; report.items++;
        const events = envelopes(holo, holon, lens, item.id);
        if (events.some((e) => claimAt(holo, e, lens, item.id) !== null)) {
          call.accounted++; report.accounted++;
          for (const e of events) report.byPubkey[e.pubkey] = (report.byPubkey[e.pubkey] || 0) + 1;
        } else if (events.length) {
          call.mismatch++; report.mismatch++; call.wouldDrop++; report.wouldDrop++;
        } else {
          call.unsigned++; report.unsigned++; call.wouldDrop++; report.wouldDrop++;
        }
      }
      if (call.wouldDrop > 0) {
        console.log(`[signing:shadow] ${holon}/${lens}: ${call.items} items, ${call.accounted} accounted, ${call.wouldDrop} would-drop (unsigned ${call.unsigned}, mismatch ${call.mismatch}, invalid-sig ${call.invalidSig})`);
      }
      return call;
    },

    /** No relays here — the transport publishes. Kept for API compatibility. */
    publishEvents() {},
    subscribeRaw() { return () => {}; },
    ensureReverse() {},
    get reverse() { return null; },
    close() {},
  };

  return signer;
}

export { MEMBERSHIP_LENS };
