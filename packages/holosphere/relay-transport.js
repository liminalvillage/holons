// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Nostr relay transport — the relay IS the wire.
//
//   write  →  every non-private put/delete is a signed kind-30078 event
//             (NIP-33 replaceable per location) published to the relay set —
//             holograms and globals included. The event goes into the store's
//             OUTBOX first and leaves it only once EVERY relay has said OK;
//             what a relay has not taken is replayed on reconnect, on wake,
//             on a backoff timer and at the next start, so a write made
//             offline is never stranded in one device's store, nor on one
//             relay.
//   read   →  a PULL. `ensureSync(holon, lens)` catches the pair up from the
//             relays (paginated backfill on a cold store, a `since` query from
//             the persisted cursor on a warm one) and resolves; reads then
//             answer from the store. A pair pulled a moment ago is fresh
//             (`freshnessMs`) and costs nothing; pulls run through a small
//             query budget so a cold start never floods the relay. A read
//             leaves NO subscription behind.
//   watch  →  a PUSH, owned by the subscriber. `watch(holon, lens)` keeps the
//             pair live for as long as someone holds the release function.
//             Every watched pair, every reverse-sync filter and every raw
//             listener share ONE multiplexed REQ per relay (a handful when the
//             filter list is long), re-issued when the set changes. Nothing
//             watched → nothing open.
//   links  →  a connection counts as alive only while the relay ANSWERS on
//             it. A socket can die without a close event (a laptop slept, a
//             phone changed network) and still read "open", so a heartbeat
//             asks every connected relay for an answer, and a wake (tab in
//             view, back online) asks at once; one that stays silent is
//             dropped. Reopening is ours, one relay at a time and with
//             backoff, and a relay that comes back is pulled from.
//
// Relays cap concurrent REQs per connection (strfry: 20 by default). A
// process that touches hundreds of (holon, lens) pairs — the bot serves
// every hub it is in — must therefore never hold a subscription per pair,
// and must not fire hundreds of catch-up queries at once either. Every event
// lands in the store through `store.apply`, which verifies it, decides
// last-writer-wins and fires the local subscribers.
//
// Event scheme (nostr-events.js / signing.js):
//   tags [["d", "holon/lens/id"], ["h", holon], ["l", lens], ["n", appname]]
// The `n` (namespace) tag scopes events to one app namespace so `Holons` and
// `HolonsDebug` can share a relay; globals (holon == null) use the `_g`
// sentinel in `h`.
//
// NIP-42 AUTH: a relay that guards reads or writes (a tenant's own relay,
// see deploy/relay/) sends an AUTH challenge; with `auth` configured for
// that relay the transport answers it with a kind-22242 event signed by its
// signer — on connect, and again when a REQ is CLOSED or an EVENT refused
// with `auth-required:`. A relay `auth` does not name is never answered:
// authenticating to a public relay would only hand it our pubkey.
//
// NIP-43 (relay access): a relay `auth` names that advertises NIP-43 in its
// NIP-11 document can be JOINED with a claim (an invite code, see
// relay-access.js). With `claim` configured the transport sends the kind-
// 28934 join request on first connect, before any read or write;
// `joinRelays(ticket)` does the same at runtime (an invite link opened after
// start), `leaveRelays()` sends the kind-28936 leave, and
// `requestClaim({ to })` asks the relay for a fresh claim (kind 28935) —
// which it mints only for a member whose rank may invite.

import { matchFilter } from 'nostr-tools/filter';
import { normalizeURL } from 'nostr-tools/utils';
import { buildEvent, getPublicKey, signEvent, verifyEvent, HOLOSPHERE_KIND } from './nostr-events.js';
import { signRemote } from './remote-signer.js';
import { NIP43_INVITE_KIND, joinRequestTemplate, leaveRequestTemplate, relayInfoUrl, supportsNip43, tagValue } from './relay-access.js';
import { createProjector } from './projections.js';
import { createReverseSync } from './reverse-sync.js';
import { GLOBAL_HOLON } from './store/address.js';
import { assertEventFits, MAX_EVENT_BYTES } from './event-size.js';

export { MAX_EVENT_BYTES };

/** `h`-tag sentinel for holon-less (global) records. */
export const GLOBAL_HOLON_TAG = GLOBAL_HOLON;

const EVENTS_NS = '_events';

/** How long a cold read waits for the relay catch-up before proceeding with
 *  whatever is local. The catch-up keeps running in the background. */
const DEFAULT_SYNC_TIMEOUT_MS = 5000;

/** Page size for the cold backfill — strfry's default `maxFilterLimit`. A
 *  relay that names a smaller cap (NIP-11 `limitation.max_limit`) is paged at
 *  its own: see `pageCap`. */
const DEFAULT_PAGE_SIZE = 500;

/** How long a relay that did not answer for its NIP-11 document is paged at
 *  our own size before it is asked again. */
const LIMIT_CAP_RETRY_MS = 10 * 60 * 1000;

/** A pair pulled this recently is answered from the store without a query:
 *  a command handler reads the same lens several times in a row. */
const DEFAULT_FRESHNESS_MS = 3000;

/** Catch-up queries in flight at once. Each is a REQ the relay counts
 *  against its per-connection cap; a few at a time saturate the link. */
const DEFAULT_MAX_CONCURRENT_QUERIES = 6;

/** Filters per live REQ. Relays bound this (strfry `maxReqFilterSize`, and an
 *  optional strict validation at 3); one REQ is the norm, this is the cap. */
const DEFAULT_MAX_FILTERS_PER_REQ = 10;

/** Values per filter list (`#h`, `authors`, …) before a second filter is cut. */
const DEFAULT_MAX_FILTER_LIST = 100;

/** Overlap re-fetched before a cursor so clock skew between writers cannot
 *  hide an event (re-applying a seen event is a no-op). */
const CATCHUP_OVERLAP_SEC = 900;

/** How long what a key holds for a one-per-key kind (its profile) is taken
 *  as read before a projection over it asks the relays again. */
const CURRENT_TTL_MS = 5 * 60 * 1000;

/** Backoff for reopening a relay's live REQ after its connection dropped or it closed the REQ. */
const REOPEN_BACKOFF_MS = [3000, 10000, 30000, 60000];

/** How often every connected relay is asked for a sign of life. */
const DEFAULT_HEARTBEAT_MS = 25000;

/** How long a relay may stay silent, asked, before its connection counts as dead. */
const DEFAULT_PROBE_TIMEOUT_MS = 5000;

/** What a probe asks for: an event nobody has, so the answer is a bare EOSE. */
const PROBE_FILTER = { ids: ['0'.repeat(64)], limit: 1 };

/** Watch/release bursts (a view mounting ten components) coalesce into one REQ. */
const FIRE_DEBOUNCE_MS = 50;

/** How long `close` waits for unacknowledged writes to reach the relays. */
const DRAIN_MS = 5000;

/** Backoff between outbox replays while no relay takes our events. */
const OUTBOX_RETRY_MS = [5000, 15000, 60000, 300000];

/** A relay verdict that will not change on retry: the event is dropped from
 *  the outbox (with a warning) instead of being resent forever. `duplicate`
 *  and `replaced` only reach here as an OK=false (the relay already holds this
 *  or a newer claim — an OK=true duplicate counts as acknowledged). Anything
 *  else — connection failure, rate limit, an unexplained refusal — is retried. */
const TERMINAL_VERDICT = /^(invalid|blocked|pow|restricted|duplicate|replaced):/i;

/** `restricted:` is a verdict on the KEY, not on the event: this key is not
 *  let in (NIP-01). On a relay we authenticate to that is a membership still
 *  to come — an invite not redeemed yet, an admin who has not approved the
 *  key (a belfry's community relay answers this until they do) — so the
 *  event is held and resent, not dropped. Anywhere else it stays final. */
const NOT_LET_IN = /^restricted:/i;

/** NIP-42 client authentication event kind. */
export const AUTH_KIND = 22242;

/**
 * Which relays the transport authenticates to (NIP-42), as a predicate over
 * a relay URL. `auth` is `false`/absent (none — the default), `true` (every
 * relay of the set), a list of relay URLs, or a `(url) => boolean`.
 */
export function authPredicate(auth, relays = []) {
  if (!auth) return () => false;
  const norm = (u) => { try { return normalizeURL(String(u)); } catch { return String(u); } };
  if (typeof auth === 'function') return (url) => { try { return !!auth(norm(url)); } catch { return false; } };
  const list = new Set((auth === true ? relays : Array.isArray(auth) ? auth : [auth]).map(norm));
  return (url) => list.has(norm(url));
}

/**
 * The relay a NIP-42 template is for (its `relay` tag), or ''. nostr-tools
 * builds the template from the challenge, so this is the relay asking.
 */
export function authRelayOf(template) {
  const t = (template?.tags || []).find((x) => x[0] === 'relay');
  return t ? String(t[1] || '') : '';
}

/** The reason nostr-tools' pool closes a relay's REQ with once that relay sent EOSE (or its wait ran out). */
const EOSE_CLOSE_REASON = 'closed automatically on eose';

/** What nostr-tools' pool FULFILS a publish with when a relay cannot be reached. */
const UNREACHABLE = /^connection (failure|skipped)/i;

const MAX_BACKFILL_PAGES = 2000;

// One import of the pool module per process. Two transports importing it at
// the same moment (two instances in one test) can each see a half-linked
// namespace under jest's ESM loader (`SimplePool is not a constructor`), and
// nothing that instance publishes ever leaves. A shared promise makes the
// second importer wait for the first.
let poolModulePromise = null;
const loadPoolModule = () => (poolModulePromise ??= import('nostr-tools/pool'));

const chunks = (list, size) => {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

const isListKey = (k) => k === 'authors' || k === 'ids' || k[0] === '#';
const sameList = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Fold filters that differ in exactly one list (`#t`, `authors`, …) into one
 * filter with the union, so N holons' identical filter shapes become one.
 * `since` takes the minimum (over-fetching is deduped by the store). A list
 * never grows past `maxList`.
 */
export function mergeFilters(filters, maxList = DEFAULT_MAX_FILTER_LIST) {
  const out = [];
  for (const f of filters) {
    if (!f || typeof f !== 'object') continue;
    const listKeys = Object.keys(f).filter(isListKey).sort();
    const base = {};
    for (const k of Object.keys(f)) if (!isListKey(k) && k !== 'since') base[k] = f[k];
    if (Array.isArray(base.kinds)) base.kinds = [...base.kinds].sort((a, b) => a - b);
    const sig = JSON.stringify([base, listKeys]);
    let merged = false;
    for (const o of out) {
      if (o.sig !== sig) continue;
      const diff = listKeys.filter((k) => !sameList(o.filter[k], f[k]));
      if (diff.length > 1) continue;
      if (diff.length === 1) {
        const union = [...new Set([...o.filter[diff[0]], ...f[diff[0]]])];
        if (union.length > maxList) continue;
        o.filter[diff[0]] = union;
      }
      if (f.since !== undefined) o.filter.since = o.filter.since === undefined ? f.since : Math.min(o.filter.since, f.since);
      merged = true;
      break;
    }
    if (!merged) {
      const copy = { ...f };
      for (const k of listKeys) copy[k] = [...new Set(f[k])];
      out.push({ sig, filter: copy });
    }
  }
  return out.map((o) => o.filter);
}

export function createRelayTransport(holo, {
  relays = [],
  privateKey,
  kind = HOLOSPHERE_KIND,
  syncTimeoutMs = DEFAULT_SYNC_TIMEOUT_MS,
  pageSize = DEFAULT_PAGE_SIZE,
  freshnessMs = DEFAULT_FRESHNESS_MS,
  maxConcurrentQueries = DEFAULT_MAX_CONCURRENT_QUERIES,
  maxFiltersPerReq = DEFAULT_MAX_FILTERS_PER_REQ,
  maxFilterList = DEFAULT_MAX_FILTER_LIST,
  heartbeatMs = DEFAULT_HEARTBEAT_MS, // 0 turns the heartbeat off (a wake still checks)
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  reopenBackoffMs = REOPEN_BACKOFF_MS,
  verbose = false,
  // Standard-kind projections (see projections.js / @holons/core/nostr).
  projections = [],
  signerFor = null,
  providerKey = null,
  // Reverse sync of external standard-kind edits (see reverse-sync.js).
  reverseSync = true,
  trustedAuthors = null,
  reverseLookbackSec,
  // NIP-42: which relays to authenticate to (see `authPredicate`), and the
  // signer for the relay-access events (kind-22242 AUTH, NIP-43 join and
  // leave) — by default the transport's own key.
  auth = false,
  authSigner = null,
  // A remote signer (remote-signer.js, NIP-46) in place of `privateKey`:
  // AUTH goes through it, and standard-kind projections are off (their
  // companions are signed locally by holon/provider keys a remote session
  // does not hold).
  remoteSigner = null,
  // NIP-43: a ticket `{ claim, proof? }` to join the relays `auth` names on
  // first connect (see relay-access.js).
  claim = null,
  // `false` skips NIP-43 entirely (a shared community relay has no gateway):
  // no join on connect, no claim requests, no leave.
  nip43 = true,
} = {}) {
  if (!relays.length) throw new Error('relay-transport: at least one relay is required');
  if (!privateKey && !remoteSigner) throw new Error('relay-transport: a privateKey is required');
  if (!holo?.store) throw new Error('relay-transport: the instance has no store');
  if (remoteSigner) {
    if (projections?.length) console.warn('[nostr-transport] projections are off with a remote signer');
    projections = [];
    reverseSync = false;
  }

  // Who this transport signs as. Not a constant: the instance logs in and out
  // while the transport lives on (see `setIdentity`).
  let pubkey = remoteSigner ? remoteSigner.pubkey : getPublicKey(privateKey);
  const app = holo.appname;
  const store = holo.store;
  const vlog = (...a) => { if (verbose) console.log('[nostr-transport]', ...a); };
  const projector = createProjector({ projections, privateKey, signerFor, providerKey, verbose });

  // ---- NIP-42 ------------------------------------------------------------------

  const authsTo = authPredicate(auth, relays);
  const authed = new Set(); // relay URLs (normalised) we answered a challenge for
  /**
   * Sign a relay's AUTH challenge — only for a relay `auth` names. nostr-tools
   * hands every challenge of every relay to the same function (pool-level
   * `automaticallyAuth`, per-call `onauth`), so the relay check lives here.
   */
  async function onauth(template) {
    const relay = authRelayOf(template);
    if (!authsTo(relay)) throw new Error(`auth not configured for ${relay || 'this relay'}`);
    if (template.kind !== AUTH_KIND) throw new Error(`refusing to sign kind ${template.kind} as AUTH`);
    if (!authSigner && !remoteSigner && !privateKey) throw new Error('signed out: nothing to authenticate with');
    const signed = authSigner ? await authSigner(template)
      : remoteSigner ? await signRemote(remoteSigner, template)
      : signEvent(template, privateKey);
    try { authed.add(normalizeURL(relay)); } catch { authed.add(relay); }
    vlog('AUTH answered for', relay);
    return signed;
  }
  // The per-call hook nostr-tools retries an `auth-required:` refusal with:
  // the relay's challenge (sent on connect) is answered the first time a REQ
  // is CLOSED or an EVENT refused for want of it; the connection then stays
  // authenticated.
  const authParams = auth ? { onauth } : {};

  let pool = null;
  let closed = false;
  const poolUp = (async () => {
    const mod = await loadPoolModule();
    // Node < 22 has no global WebSocket, and nostr-tools then reports every
    // publish as a connection failure — hand it the `ws` implementation. In
    // the browser this branch is dead code.
    if (typeof globalThis.WebSocket === 'undefined') {
      try {
        const { default: WS } = await import('ws');
        mod.useWebSocketImplementation(WS);
      } catch (e) {
        console.warn('[nostr-transport] no WebSocket implementation available:', e?.message);
      }
    }
    // Neither `enableReconnect` nor `enablePing`: links are kept here (see
    // `checkLinks` and `openLive`). The pool's reconnect gives a relay up
    // after one refused attempt, does not say when it succeeded, and resumes
    // every filter after the last event seen, which skips events of that same
    // second and back-dated ones (gift wraps).
    // NIP-42 rides the per-call `onauth` (see `authParams`), not the pool's
    // `automaticallyAuth`: nostr-tools rethrows a REFUSED automatic AUTH as an
    // unhandled rejection — a key the relay does not list would crash a Node
    // host — while a per-call retry settles into the REQ's or EVENT's own
    // result (a CLOSED reason, a `restricted:` verdict).
    pool = new mod.SimplePool({ enableReconnect: false, enablePing: false });
    return pool;
  })();

  // ---- NIP-43 ------------------------------------------------------------------

  const infos = new Map(); // relay URL → Promise<NIP-11 document | null>
  /** A relay's NIP-11 document (cached once it answered), or null. */
  function relayInfo(url) {
    if (infos.has(url)) return infos.get(url);
    const p = (async () => {
      if (typeof fetch !== 'function') return null;
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = setTimeout(() => ctl?.abort(), syncTimeoutMs);
      if (typeof timer?.unref === 'function') timer.unref();
      try {
        const res = await fetch(relayInfoUrl(url), { headers: { Accept: 'application/nostr+json' }, ...(ctl ? { signal: ctl.signal } : {}) });
        return res.ok ? await res.json() : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    })();
    infos.set(url, p);
    p.then((doc) => { if (!doc) infos.delete(url); }).catch(() => infos.delete(url));
    return p;
  }

  /** The relays of the set we authenticate to that speak NIP-43, with their documents. */
  async function accessRelays() {
    const out = [];
    if (nip43 === false) return out;
    for (const url of relays) {
      if (!authsTo(url)) continue;
      const info = await relayInfo(url);
      if (supportsNip43(info)) out.push({ url, info });
    }
    return out;
  }

  const signAccess = async (template) => {
    if (!authSigner && !remoteSigner && !privateKey) throw new Error('signed out: nothing to sign a relay-access request with');
    return authSigner ? authSigner(template)
      : remoteSigner ? signRemote(remoteSigner, template)
      : signEvent(template, privateKey);
  };

  /** Publish one relay-access request to one relay: `{ relay, ok, message }`. */
  async function sendAccess(p, url, template) {
    try {
      const event = await signAccess(template);
      const [r] = await Promise.allSettled(p.publish([url], event, authParams));
      const message = String(r.status === 'fulfilled' ? r.value ?? '' : r.reason?.message ?? r.reason ?? '');
      return { relay: url, ok: r.status === 'fulfilled' && !UNREACHABLE.test(message), message };
    } catch (e) {
      return { relay: url, ok: false, message: String(e?.message ?? e) };
    }
  }

  async function joinWith(p, ticket) {
    if (!ticket?.claim) return [];
    const results = [];
    for (const { url } of await accessRelays()) {
      const r = await sendAccess(p, url, joinRequestTemplate(ticket));
      vlog('NIP-43 join', url, r.ok, r.message);
      results.push(r);
    }
    return results;
  }

  // Reads and writes wait for the first-connect join, so the first REQ a
  // newcomer sends already counts them as a member.
  const poolReady = poolUp.then(async (p) => {
    if (claim?.claim) await joinWith(p, claim).catch(() => []);
    return p;
  });

  const normHolon = (h) => (h === null || h === undefined || h === '' ? null : h);
  const wireHolon = (h) => (normHolon(h) === null ? GLOBAL_HOLON_TAG : String(h));
  const pairKey = (h, lens) => `${wireHolon(h)}|${lens}`;

  // ---- query budget ----------------------------------------------------------

  let slots = 0;
  const waiting = [];
  function withSlot(fn) {
    return new Promise((resolve, reject) => {
      const run = async () => {
        slots++;
        try { resolve(await fn()); } catch (e) { reject(e); } finally {
          slots--;
          const next = waiting.shift();
          if (next) next();
        }
      };
      if (slots < maxConcurrentQueries) run();
      else waiting.push(run);
    });
  }

  /**
   * One bounded relay query (a REQ closed on EOSE) through the budget:
   * `{ events, answered }`. `answered` says a relay really sent its EOSE —
   * nostr-tools ends a query the same way when every relay failed to connect
   * or the wait ran out (its `querySync` cannot tell), and "nothing arrived"
   * then means "nobody answered", not "there is nothing". A query that took
   * the whole wait counts as unanswered: some relay ran into the timeout.
   * `eose` is the weaker claim: at least one relay answered.
   */
  function queryDetailed(filter) {
    return withSlot(async () => {
      if (closed) return { events: [], answered: false };
      const p = await poolReady;
      if (closed) return { events: [], answered: false };
      const started = Date.now();
      return new Promise((resolve) => {
        const events = [];
        p.subscribeEose(relays, filter, {
          maxWait: syncTimeoutMs,
          ...authParams,
          receivedEvent,
          onevent(event) { events.push(event); },
          onclose(reasons) {
            // nostr-tools ≥ 2.24 gives each close as { url, reason }, before that a string.
            const eose = (reasons || []).some((r) => String(r?.reason ?? r) === EOSE_CLOSE_REASON);
            resolve({ events, eose, answered: eose && Date.now() - started < syncTimeoutMs });
          },
        });
      });
    });
  }

  /** One bounded relay query through the budget: the events. */
  const query = (filter) => queryDetailed(filter).then((r) => r.events);

  // ---- links: is anybody there? ----------------------------------------------

  const heard = new Map(); // relay URL (normalised) → when an event last came from it
  /** Per-REQ hook: an event off a relay is a sign of life (see `answers`). */
  const receivedEvent = (relay) => { if (relay?.url) heard.set(relay.url, Date.now()); };

  /**
   * Does this relay answer on the connection we hold? Any answer counts, a
   * refusal included, and so does any event it sent meanwhile: a slow link
   * busy with a long backfill is alive.
   */
  function answers(p, url) {
    const started = Date.now();
    return new Promise((resolve) => {
      p.subscribeEose([url], { ...PROBE_FILTER }, {
        maxWait: probeTimeoutMs,
        onevent() {},
        onclose: () => resolve(Date.now() - started < probeTimeoutMs || (heard.get(url) || 0) > started),
      });
    });
  }

  /**
   * Close the connections to `urls`; what was open on them ends now, and the
   * next REQ or EVENT opens a new one. nostr-tools forgets a relay by URL
   * when its socket finally closes, which for a dead one is long after a new
   * connection took its place, so the old one is told to keep quiet.
   */
  function dropLinks(p, urls) {
    const old = urls.map((url) => p.relays?.get?.(normalizeURL(url)));
    try { p.close(urls); } catch { /* already gone */ }
    for (const relay of old) if (relay) relay.onclose = null;
  }

  /** Ask every connected relay for an answer and drop the ones that stay silent. */
  let checking = null;
  function checkLinks() {
    if (closed) return Promise.resolve();
    checking ??= (async () => {
      const p = await poolReady;
      const connected = [...p.listConnectionStatus()].filter(([, up]) => up).map(([url]) => url);
      await Promise.all(connected.map(async (url) => {
        if (closed || await answers(p, url) || closed) return;
        vlog('no answer, dropping the connection to', url);
        dropLinks(p, [url]);
      }));
    })().catch((e) => vlog('link check failed:', e?.message)).finally(() => { checking = null; });
    return checking;
  }

  const heartbeat = heartbeatMs > 0 ? setInterval(checkLinks, heartbeatMs) : null;
  if (typeof heartbeat?.unref === 'function') heartbeat.unref();

  // What a key has NOW for a kind that is one event per key (kind 0), for a
  // projection that must be signed over it (projections.js `over`). Kept for
  // a few minutes, and kept current by what the live REQ and our own
  // publishes show, so a burst of profile writes is one query.
  const currents = new Map(); // `${kind}|${pubkey}` → { at, event | null }
  async function currentOf(kind, author) {
    const key = `${kind}|${author}`;
    const hit = currents.get(key);
    if (hit && Date.now() - hit.at < CURRENT_TTL_MS) return { answered: true, event: hit.event };
    const { events, eose } = await queryDetailed({ kinds: [kind], authors: [author], limit: 1 });
    if (!eose && !events.length) return hit ? { answered: true, event: hit.event } : { answered: false, event: null };
    let newest = hit?.event || null;
    for (const e of events) {
      if (e?.kind !== kind || e.pubkey !== author || !verifyEvent(e)) continue;
      if (!newest || e.created_at > newest.created_at) newest = e;
    }
    currents.set(key, { at: Date.now(), event: newest });
    if (currents.size > 5000) currents.delete(currents.keys().next().value);
    return { answered: true, event: newest };
  }
  /**
   * An event of a tracked (kind, key) went by: it is what the key has now.
   * One off the wire is checked first — its fields end up in an event we
   * sign (a forged `lud16` would be ours to answer for).
   */
  function noteCurrent(event, own = false) {
    const c = currents.size ? currents.get(`${event.kind}|${event.pubkey}`) : null;
    if (!c || (c.event && event.created_at <= c.event.created_at)) return;
    if (!own && !verifyEvent(event)) return;
    c.event = event;
  }

  const reverse = reverseSync && projector.enabled
    ? createReverseSync(holo, { query, relays, projector, pubkey: () => pubkey, trustedAuthors, lookbackSec: reverseLookbackSec, freshnessMs, verbose })
    : null;

  // ---- publishing ------------------------------------------------------------

  // The outbox: every event we publish sits in the store until EVERY relay
  // has acknowledged it (or refused it for good). One relay's OK is not
  // enough: relays do not sync with each other, so an event only one of them
  // took is lost if that relay later loses its data, and is invisible to a
  // reader of the other. `send` is the wire attempt; `publishEvent` is
  // enqueue + send; `flushOutbox` resends whatever is still waiting.
  //
  // `owed` (event id → relays that have not answered for good) lives in
  // memory only: an outbox reopened after a restart owes every relay again,
  // and a relay that already holds the event answers `duplicate`, which
  // counts as taken. `shut` names the relays that answered `restricted:` to
  // this key (see NOT_LET_IN), so the warning is given once a relay.
  //
  // `inflight` maps an event id to the promise of the wire attempt now out
  // for it, so a flush (and `close`) can wait for a first attempt instead of
  // skipping it.
  const outbox = { timer: null, attempts: 0, flushing: null, inflight: new Map(), owed: new Map(), shut: new Set() };

  function owedBy(event) {
    let set = outbox.owed.get(event.id);
    if (!set) { set = new Set(relays); outbox.owed.set(event.id, set); }
    return set;
  }

  function done(event) {
    outbox.owed.delete(event.id);
    store.outboxRemove(event.id);
  }

  function scheduleOutboxRetry() {
    if (closed || outbox.timer || !store.outboxSize()) return;
    const delay = OUTBOX_RETRY_MS[Math.min(outbox.attempts++, OUTBOX_RETRY_MS.length - 1)];
    outbox.timer = setTimeout(() => { outbox.timer = null; flushOutbox().catch(() => {}); }, delay);
    if (typeof outbox.timer.unref === 'function') outbox.timer.unref();
  }

  /**
   * One wire attempt to the relays that still owe this event, minus `skip`
   * (relays a resend pass already found down). Each relay that says OK, or
   * gives a verdict that will not change on retry, is settled; one that is
   * unreachable, times out or refuses for a passing reason stays owed and
   * joins `skip`; one that does not let this key in yet stays owed. Resolves to how many relays acknowledged on this attempt;
   * the event leaves the outbox once no relay owes it.
   */
  async function send(event, skip = null) {
    if (closed || !event) return 0;
    if (outbox.inflight.has(event.id)) return 0;
    const owed = owedBy(event);
    const targets = [...owed].filter((r) => !skip?.has(r));
    if (!targets.length) return 0;
    let settle;
    outbox.inflight.set(event.id, new Promise((r) => { settle = r; }));
    let acked = 0;
    try {
      const p = await poolReady;
      if (closed) return 0;
      const results = await Promise.allSettled(p.publish(targets, event, authParams));
      // nostr-tools: a relay's OK fulfils with its message, an unreachable
      // relay FULFILS (or, in newer versions, rejects) with "connection
      // failure: …", and an OK=false or a timeout rejects. Only the first is
      // an acknowledgement.
      const refusals = [];
      results.forEach((x, i) => {
        const relay = targets[i];
        const reason = String(x.status === 'fulfilled' ? x.value ?? '' : (x.reason?.message ?? x.reason ?? ''));
        if (x.status === 'fulfilled' && !UNREACHABLE.test(reason)) {
          acked++;
          owed.delete(relay);
          if (outbox.shut.delete(relay)) console.warn(`[nostr-transport] ${relay} lets this key in now: held writes are going out`);
        } else if (NOT_LET_IN.test(reason) && authsTo(relay)) {
          // Held, and NOT added to `skip`: some relays say `restricted:` of
          // one event (a group we are not in), and skipping the relay for the
          // pass would then keep every later event from it for good.
          if (!outbox.shut.has(relay)) {
            outbox.shut.add(relay);
            console.warn(`[nostr-transport] ${relay} does not let this key in yet (${reason}): writes are held and resent`);
          }
          vlog('publish held for', relay, event.id, reason);
        } else if (TERMINAL_VERDICT.test(reason) || reason === 'duplicate url') {
          refusals.push(`${relay}: ${reason}`);
          owed.delete(relay);
        } else {
          vlog('publish not taken by', relay, event.id, reason);
          skip?.add(relay);
        }
      });
      if (refusals.length) {
        console.warn(`[nostr-transport] refused for good ${event.id} (${refusals.join('; ')})`);
      }
      // A resend pass (`skip` set) arms the retry timer itself, once.
      if (!owed.size) done(event);
      else if (!skip) scheduleOutboxRetry();
      return acked;
    } catch (e) {
      vlog('publish failed:', e?.message);
      if (!skip) scheduleOutboxRetry();
      return acked;
    } finally {
      outbox.inflight.delete(event.id);
      settle();
    }
  }

  function publishEvent(event) {
    if (closed || !event) return;
    for (const id of store.outboxAdd(event)) outbox.owed.delete(id);
    send(event).catch(() => {});
  }

  /**
   * Resend every event still awaiting a relay, oldest first. Waits first for
   * the attempts already out (a burst of puts has each first attempt in
   * flight), then resends what they left. A relay that fails once is skipped
   * for the rest of the pass, so a dead relay costs one attempt per pass
   * rather than one per event; the retry timer comes back for it. Runs once
   * at a time; a call during a run returns the running one. Resolves to the
   * number of events that left the outbox during the pass.
   */
  function flushOutbox() {
    if (closed) return Promise.resolve(0);
    if (outbox.flushing) return outbox.flushing;
    if (outbox.timer) { clearTimeout(outbox.timer); outbox.timer = null; }
    outbox.flushing = (async () => {
      const before = new Set(store.outboxList().map((e) => e.id));
      await Promise.all([...outbox.inflight.values()]);
      const skip = new Set();
      let progressed = false;
      for (const event of store.outboxList()) {
        if (closed || skip.size >= relays.length) break; // every relay is down this pass
        if (outbox.inflight.has(event.id)) continue; // a live write's first attempt, started since
        if (await send(event, skip)) progressed = true;
      }
      const still = new Set(store.outboxList().map((e) => e.id));
      const left = [...before].filter((id) => !still.has(id)).length;
      // Back off only while the retries get nowhere: a relay that stays down
      // must not be retried every few seconds just because live writes keep
      // reaching the others.
      if (progressed) outbox.attempts = 0;
      if (store.outboxSize()) scheduleOutboxRetry();
      return left;
    })().finally(() => { outbox.flushing = null; });
    return outbox.flushing;
  }

  // What the last run left behind goes out as soon as the pool is up.
  poolReady.then(() => { if (store.outboxSize()) flushOutbox().catch(() => {}); }).catch(() => {});

  function buildFor(holon, lens, item, content) {
    // Only a local key can sign synchronously here; a remote session's
    // writes always arrive signed by the signing layer.
    if (!privateKey) throw new Error('relay-transport: nothing to sign this write with (signed out, or a remote signer: sign before publishing)');
    return buildEvent({
      holon: wireHolon(holon),
      lens,
      item,
      sk: privateKey,
      kind,
      content,
      created_at: store.nextCreatedAt(normHolon(holon), lens, String(item.id)),
      extraTags: [['n', app]],
    });
  }

  function withId(item, key) {
    if (!item) return null;
    if (item.id != null) return item;
    if (key == null) return null; // nothing addressable to replace on the relay
    return { ...item, id: String(key) };
  }

  /**
   * Publish a write. Fire-and-forget — never blocks the put. The signing
   * layer normally hands over the event it already issued (`signedEvent`) so
   * the wire carries exactly what the store holds; without one the transport
   * signs with its own key and applies that event locally.
   */
  function publishWrite(holon, lens, item, { key, signedEvent, skipProjections = false, content } = {}) {
    if (closed) return;
    try {
      const addressed = withId(item, key);
      let event = signedEvent;
      if (!event) {
        if (!addressed) return;
        event = buildFor(holon, lens, addressed, content);
        assertEventFits(event, `${holon}/${lens}`);
        store.apply(event, { origin: 'local' });
      } else {
        assertEventFits(event, `${holon}/${lens}`);
      }
      publishEvent(event);
      // Standard-kind projections ride alongside; never ingested back here (the
      // store only accepts `kind`) — external edits of them arrive via
      // reverse-sync.js, and a write that folds such an edit in must not
      // re-project it (`skipProjections`).
      if (skipProjections || !addressed) return;
      const send = (events) => { for (const p of events) { noteCurrent(p, true); publishEvent(p); } };
      const projected = projector.projectWrite(holon, lens, addressed, currentOf);
      if (Array.isArray(projected)) send(projected);
      else projected.then(send).catch((e) => vlog('projection failed:', e?.message));
    } catch (e) {
      // Oversized events fail the put; the relay would drop them silently.
      if (e?.name === 'EventTooLargeError') throw e;
      vlog('publishWrite failed:', e?.message);
    }
  }

  /** Publish a tombstone so the delete travels the wire (+ NIP-09 retractions). */
  function publishDelete(holon, lens, key, signedEvent = null) {
    if (closed || key == null) return;
    publishWrite(holon, lens, { id: String(key), _deleted: true }, { signedEvent, skipProjections: true });
    for (const p of projector.eventsForDelete(holon, lens, key)) publishEvent(p);
  }

  // ---- ingesting -------------------------------------------------------------

  function ingest(event) {
    if (closed || !event) return { applied: false, reason: 'closed' };
    const r = store.apply(event, { origin: 'remote' });
    if (r.applied) vlog('ingested', event.id.slice(0, 8), r.record.lens, r.record.id, r.record.item?._deleted ? '(tombstone)' : '');
    else if (r.reason === 'invalid') vlog('dropped forged event', event.id);
    return r;
  }

  /**
   * Did the store account for this event? Only such events may move a sync
   * cursor — an allow-list: any other reason ('future', 'kind', 'closed', a
   * forged signature) advancing it would silently skip history on the next
   * catch-up. A single far-future event used to drag a backfill's cursor past
   * everything published until that date.
   */
  function accounted(r) {
    return !!r?.record && (r.applied || r.reason === 'seen' || r.reason === 'stale');
  }

  // ---- pairs: one state per (holon, lens) ever touched --------------------------

  const pairs = new Map(); // key -> state

  /**
   * Every wire a lens is carried on, as `{ wire, filter }`.
   *
   * The legacy envelope is always first and always id `'30078'`, which is what
   * keeps cursors already on disk resolving to the same key. A lens whose
   * codec claims a standard kind contributes its own REQ shapes after it. The
   * wire id is derived from the kinds so it stays stable across restarts;
   * cursors are per wire, so a lens can be warm on one and cold on another.
   */
  function filtersFor(holon, lens) {
    const out = [{
      wire: '30078',
      filter: { kinds: [kind], '#h': [wireHolon(holon)], '#l': [String(lens)], '#n': [app] },
    }];
    const seen = new Set(['30078']);
    for (const w of store.wire?.wiresFor?.(lens) || []) {
      let filters = [];
      try { filters = w.filters?.(wireHolon(holon)) || []; } catch (e) { vlog('wire filters failed:', w.lens, e?.message); }
      for (const filter of filters) {
        let id = `std:${[...(filter.kinds || [])].sort((a, b) => a - b).join('-')}`;
        while (seen.has(id)) id += '+';
        seen.add(id);
        out.push({ wire: id, filter });
      }
    }
    return out;
  }

  function pairState(holon, lens) {
    const h = normHolon(holon);
    const key = pairKey(h, lens);
    let st = pairs.get(key);
    if (!st) {
      st = {
        key, holon: h, lens: String(lens),
        wires: filtersFor(h, lens).map(({ wire, filter }) => ({ wire, filter, synced: false })),
        watchers: 0, freshAt: 0, inflight: null, bounded: null,
      };
      pairs.set(key, st);
    }
    return st;
  }

  // ---- pull ------------------------------------------------------------------

  const limitCaps = new Map(); // relay URL → { known, at, cap: Promise<number | null> }
  /**
   * The most events a relay returns for one filter (NIP-11
   * `limitation.max_limit`), or null when it names none. A relay clamps a
   * larger `limit` to it WITHOUT saying so, and answers a filter with no
   * `limit` with the same number, newest first (rnostr: 300 on a belfry's
   * community relay). A walk that asked for more would read a clamped page
   * as the end of history.
   */
  function relayLimitCap(url) {
    const hit = limitCaps.get(url);
    if (hit && (hit.known || Date.now() - hit.at < LIMIT_CAP_RETRY_MS)) return hit.cap;
    const entry = { known: false, at: Date.now(), cap: null };
    entry.cap = relayInfo(url).then((doc) => {
      if (doc) entry.known = true;
      const n = Number(doc?.limitation?.max_limit);
      return Number.isInteger(n) && n > 0 ? n : null;
    }, () => null);
    limitCaps.set(url, entry);
    return entry.cap;
  }

  /** The page every relay of the set fills: ours, cut to the smallest cap a relay names. */
  async function pageCap() {
    let size = pageSize;
    for (const cap of await Promise.all(relays.map(relayLimitCap))) if (cap && cap < size) size = cap;
    return size;
  }

  /**
   * Paginated backfill of a wire the store has never synced (or, with
   * `since` in the filter and `from` as the first `until`, of the part of a
   * catch-up window one answer could not hold). Returns the newest
   * created_at seen.
   *
   * NIP-01 pages by `until` alone, at one-second resolution. A burst of
   * writes in the same second can fill a whole page, and `until = oldest`
   * would then return that same page forever. So every full page is followed
   * by a drain of its boundary second (`since = until = oldest`) and the walk
   * moves to `oldest - 1`: strictly older, every time. A second holding more
   * events than the relay's page cap is the one thing this cannot see.
   */
  async function backfill(filter, from) {
    const size = await pageCap();
    let until = from;
    let newest = 0;
    let complete = true;   // every page was answered by a relay
    const fetchPage = async (q) => {
      const r = await queryDetailed(q);
      if (!r.answered) complete = false;
      return r.events;
    };
    const take = (events) => {
      let oldest = Infinity;
      for (const e of events) {
        if (e.created_at < oldest) oldest = e.created_at;
        if (accounted(ingest(e)) && e.created_at > newest) newest = e.created_at;
      }
      return oldest;
    };
    for (let page = 0; page < MAX_BACKFILL_PAGES; page++) {
      const q = { ...filter, limit: size };
      if (until !== undefined) q.until = until;
      const events = await fetchPage(q);
      if (!events.length) break;
      const oldest = take(events);
      if (events.length < size) break; // the end of history
      // No `limit`: the relay answers with as much of that second as it will
      // give (strfry: its `maxFilterLimit`), which `limit` would only cut.
      take(await fetchPage({ ...filter, since: oldest, until: oldest }));
      if (oldest <= 0) break;
      until = oldest - 1;
      // Out of pages with history left: the walk did not reach the end.
      if (page === MAX_BACKFILL_PAGES - 1) complete = false;
    }
    return { newest, complete };
  }

  /**
   * Fetch what was published since a cursor. Returns the newest created_at seen.
   *
   * The query carries no `limit`, and a relay answers it with at most its own
   * cap, newest first. An answer that fills a page may therefore have left
   * the older part of the window behind — and the cursor is about to move
   * past it. So a full answer is followed by a walk from its oldest event
   * down to `since`.
   */
  async function catchUp(filter, since) {
    const size = await pageCap();
    const { events, answered } = await queryDetailed({ ...filter, since });
    let newest = 0;
    let oldest = Infinity;
    for (const e of events) {
      if (e.created_at < oldest) oldest = e.created_at;
      if (accounted(ingest(e)) && e.created_at > newest) newest = e.created_at;
    }
    if (answered && events.length >= size) {
      const walked = await backfill({ ...filter, since }, oldest);
      return { newest: Math.max(newest, walked.newest), complete: walked.complete };
    }
    return { newest, complete: answered };
  }

  /** Is this pair carried by the live REQ right now (so a pull is redundant)? `freshAt` 0: not until it is pulled again. */
  const liveCovers = (st) => st.watchers > 0 && st.freshAt > 0 && live.covers.has(st.key) && st.wires.every((w) => w.synced);

  /**
   * Catch a (holon, lens) up from the relays. The returned promise resolves
   * after the catch-up, bounded by `syncTimeoutMs` so an unreachable relay
   * never blocks reads; the catch-up itself continues in the background and
   * the cursor is only advanced once it completes. A pair pulled within
   * `freshnessMs`, or carried live, resolves at once.
   */
  function ensureSync(holon, lens) {
    if (closed || !lens || String(lens) === EVENTS_NS) return Promise.resolve();
    const st = pairState(holon, lens);
    if (liveCovers(st)) return Promise.resolve();
    if (st.inflight) return st.bounded;
    if (Date.now() - st.freshAt < freshnessMs) return Promise.resolve();

    st.inflight = (async () => {
      // Each wire catches up on its own cursor. A lens long warm on the
      // envelope still BACKFILLS a wire it has never carried, instead of
      // catching up from a `since` that belongs to a different stream.
      await Promise.all(st.wires.map(async (w) => {
        // A cursor is written only by a pull a relay ANSWERED in full, so a
        // wire that has one was walked to the end of its history once.
        // `since: 0` is what an empty lens leaves — and what a pull nobody
        // answered used to leave: walk it again, it is a single page.
        const stored = store.getCursor(st.holon, st.lens, w.wire);
        const cursor = stored && stored.since > 0 ? stored : null;
        let newest = cursor?.since || 0;
        try {
          const pulled = !cursor ? await backfill(w.filter)
            : await catchUp(w.filter, Math.max(0, cursor.since - CATCHUP_OVERLAP_SEC));
          newest = Math.max(newest, pulled.newest);
          // A backfill that timed out or reached no relay is not a sync: the
          // wire stays unsynced and cursor-less, so the next pull walks the
          // history again instead of catching up from wherever this one
          // stopped — and nothing reads "the relays hold no more than this"
          // into it (the founder pin in genesis.js, core's `caughtUp`). Live
          // events move the cursor only on a synced wire, for the same reason.
          if (!closed && (cursor || pulled.complete)) {
            w.synced = true;
            store.setCursor(st.holon, st.lens, newest, w.wire);
          }
        } catch (e) {
          vlog('catch-up failed:', e?.message);
        }
      }));
      if (!closed) st.freshAt = Date.now();
      // External edits of this holon's projections ride the same pull, in
      // the background: the read does not wait for a fold.
      reverse?.pull(st.holon)?.catch(() => {});
    })().finally(() => { st.inflight = null; st.bounded = null; });
    st.bounded = Promise.race([
      st.inflight,
      new Promise((resolve) => {
        const t = setTimeout(resolve, syncTimeoutMs);
        if (typeof t.unref === 'function') t.unref();
      }),
    ]);
    return st.bounded;
  }

  /** Pull every watched pair again, whatever the live REQ carries. */
  function pullWatched() {
    return Promise.all([...pairs.values()].filter((st) => st.watchers > 0).map((st) => {
      const pull = () => { st.freshAt = 0; return ensureSync(st.holon, st.lens); };
      if (!st.inflight) return pull();
      // A pull already out may have asked before the relay was back: go again
      // once it is over, without making the caller wait for a long walk.
      st.inflight.then(pull, pull).catch(() => {});
      return st.bounded;
    }));
  }

  /**
   * After a wake or a reconnect: drop the connections that died meanwhile (a
   * pull over one would wait for an answer that never comes), then re-pull
   * the watched pairs, mark the rest stale, reopen what is down without
   * waiting for its backoff and resend the outbox.
   */
  let resyncing = null;
  function resync() {
    if (closed || resyncing) return resyncing || Promise.resolve();
    resyncing = (async () => {
      await checkLinks();
      if (closed) return;
      for (const link of links.values()) resetLink(link);
      for (const st of pairs.values()) st.freshAt = 0;
      scheduleFire(0);
      await Promise.all([flushOutbox().catch(() => 0), pullWatched().catch(() => {})]);
    })().finally(() => { resyncing = null; });
    return resyncing;
  }

  // A browser tab that comes back online or into view catches up right away.
  const onOnline = () => { resync().catch(() => {}); };
  const onVisible = () => { if (typeof document === 'undefined' || document.visibilityState === 'visible') resync().catch(() => {}); };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', onOnline);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  }

  // ---- push: ONE multiplexed live REQ per relay ---------------------------------

  const raws = new Set(); // { filter, onevent }
  // `sig` names the filter set wanted open, `covers` the pairs it carries,
  // `seen` the events it already brought (every relay sends each of them).
  const live = { covers: new Set(), sig: '', timer: null, seen: new Set(), run: 0 };
  // One link per relay: the REQs open on it (none: it is down) and, while it
  // is down, the timer that opens them again.
  const links = new Map(relays.map((url) => [url, { url, subs: [], attempts: 0, timer: null, missed: false }]));

  /** Keep (holon, lens) live until the returned release is called. */
  function watch(holon, lens) {
    if (closed || !lens || String(lens) === EVENTS_NS) return () => {};
    const st = pairState(holon, lens);
    st.watchers++;
    if (st.watchers === 1) {
      reverse?.ensure(st.holon);
      scheduleFire();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      st.watchers--;
      if (st.watchers === 0) scheduleFire();
    };
  }

  /** A raw live listener on the relay set (any filter). Returns a close function. */
  function subscribeRaw(filter, onevent) {
    if (closed || !filter) return () => {};
    const entry = { filter: { ...filter }, onevent };
    raws.add(entry);
    scheduleFire();
    return () => { if (raws.delete(entry)) scheduleFire(); };
  }

  function scheduleFire(delay = FIRE_DEBOUNCE_MS) {
    if (closed) return;
    if (live.timer) clearTimeout(live.timer);
    live.timer = setTimeout(() => {
      live.timer = null;
      fire().catch((e) => vlog('live REQ failed:', e?.message));
    }, delay);
    if (typeof live.timer.unref === 'function') live.timer.unref();
  }

  /** The filter set the live REQ carries right now, and the pairs it covers. */
  async function liveFilters() {
    const since = Math.max(0, Math.floor(Date.now() / 1000) - CATCHUP_OVERLAP_SEC);
    const watched = [...pairs.values()].filter((s) => s.watchers > 0);
    const keys = new Set(watched.map((s) => s.key));
    const filters = [];
    // The envelope: one filter for every watched holon, all its lenses. Live
    // traffic is small, and a lens the view did not ask for simply lands in
    // the cache — far cheaper than a filter per pair.
    const holons = [...new Set(watched.map((s) => wireHolon(s.holon)))];
    for (const chunk of chunks(holons, maxFilterList)) filters.push({ kinds: [kind], '#h': chunk, '#n': [app], since });
    // Standard-kind wires and reverse-sync shapes, folded across holons.
    const std = [];
    for (const s of watched) for (const w of s.wires) if (w.wire !== '30078') std.push({ ...w.filter, since });
    if (reverse) {
      for (const h of new Set(watched.map((s) => s.holon))) {
        try { std.push(...await reverse.liveFilters(h)); } catch (e) { vlog('reverse filters failed:', e?.message); }
      }
    }
    filters.push(...mergeFilters(std, maxFilterList));
    // Raw listeners keep their own shape, `since` included, on every fire: a
    // gift wrap (NIP-59) carries a created_at randomised days into the past,
    // so "resume past what was last seen" would lose the next one. Replays
    // are the listener's to dedupe (they already are).
    for (const r of raws) filters.push({ ...r.filter });
    return { filters, keys };
  }

  /** Forget a link's backoff: the next `fire` opens it if it is down. */
  function resetLink(link) {
    if (link.timer) clearTimeout(link.timer);
    link.timer = null;
    link.attempts = 0;
  }

  /** Close a link's REQs. Emptied first: what they report from here on is not a drop. */
  function closeLink(link) {
    const subs = link.subs;
    link.subs = [];
    for (const s of subs) { try { s.close('closed by caller'); } catch { /* ignore */ } }
  }

  function closeLive() {
    for (const link of links.values()) {
      closeLink(link);
      if (link.timer) clearTimeout(link.timer);
      link.timer = null;
    }
    live.covers = new Set();
    live.sig = '';
    live.seen = new Set();
  }

  /** A relay's live REQ ended without us closing it: open it again after a while. */
  function linkDown(link) {
    closeLink(link);
    link.missed = true;
    if (![...links.values()].some((l) => l.subs.length)) live.covers = new Set();
    if (link.timer) clearTimeout(link.timer);
    link.timer = setTimeout(() => {
      link.timer = null;
      fire().catch((e) => vlog('live REQ failed:', e?.message));
    }, reopenBackoffMs[Math.min(link.attempts++, reopenBackoffMs.length - 1)]);
    if (typeof link.timer.unref === 'function') link.timer.unref();
  }

  /** Open the live REQ on one relay. */
  function openLive(p, link, filters) {
    const subs = [];
    link.subs = subs;
    const seen = live.seen;
    for (const group of chunks(filters, maxFiltersPerReq)) {
      subs.push(p.subscribeMap(group.map((filter) => ({ url: link.url, filter })), {
        ...authParams,
        receivedEvent,
        // Marked as seen on arrival, verified, and not before: a relay cannot
        // hide an event by sending a forgery under its id first.
        alreadyHaveEvent: (id) => seen.has(id),
        onevent: (evt) => { seen.add(evt.id); dispatch(evt); },
        oneose: () => {
          if (closed || link.subs !== subs) return;
          link.attempts = 0;
          // Back after an outage: the REQ only reaches `CATCHUP_OVERLAP_SEC`
          // into the past, so what came before is pulled from the cursors.
          if (link.missed) { link.missed = false; pullWatched().catch(() => {}); }
        },
        onclose: () => { if (!closed && link.subs === subs) linkDown(link); },
      }));
    }
  }

  function dispatch(evt) {
    if (closed || !evt) return;
    if (currents.size) noteCurrent(evt);
    for (const r of raws) {
      let hit = false;
      try { hit = matchFilter(r.filter, evt); } catch { hit = false; }
      if (!hit) continue;
      try { r.onevent(evt); } catch { /* listener */ }
    }
    if (store.wire?.accepts?.(evt.kind)) {
      const r = ingest(evt);
      // Allow-list, not a deny-list: the cursor may only follow an event this
      // store actually accounted for. A deny-list let every reason nobody had
      // thought of yet ('kind', 'untrusted', 'closed') advance the cursor,
      // which silently skips that history on the next catch-up.
      if (accounted(r)) {
        const st = pairs.get(pairKey(r.record.holon, r.record.lens));
        const w = st?.wires.find((x) => (x.filter.kinds || []).includes(evt.kind));
        if (w?.synced) store.setCursor(st.holon, st.lens, evt.created_at, w.wire);
      }
    }
    reverse?.ingest(evt)?.catch?.(() => {});
  }

  /**
   * Make what is open match what is wanted: a changed set replaces the live
   * REQ everywhere, an unchanged one is only opened on the relays where it is
   * down (and not waiting out a backoff). Nothing to do → no-op.
   */
  async function fire() {
    if (closed) return;
    const run = ++live.run;
    const p = await poolReady;
    if (closed) return;
    const { filters, keys } = await liveFilters();
    // A later call has read a later set: that one decides.
    if (closed || run !== live.run) return;
    const sig = JSON.stringify(filters.map((f) => ({ ...f, since: 0 })));
    // Replace: the old REQ is closed before the new one opens, so the relay
    // never counts both. The overlap `since` covers the gap.
    if (sig !== live.sig) closeLive();
    live.sig = sig;
    if (!filters.length) return;
    for (const link of links.values()) if (!link.subs.length && !link.timer) openLive(p, link, filters);
    if (![...links.values()].some((l) => l.subs.length)) return;
    live.covers = keys;
    // A pair that joined the live set never caught up, or went stale while
    // the REQ was down: pull it now so the store is current under the REQ.
    for (const key of keys) {
      const st = pairs.get(key);
      if (st && (!st.wires.every((w) => w.synced) || st.freshAt === 0)) ensureSync(st.holon, st.lens).catch(() => {});
    }
  }

  /** Publish already-signed events (any kind) to the relay set. */
  function publishEvents(events) {
    for (const e of Array.isArray(events) ? events : [events]) {
      if (e && e.id) publishEvent(e);
    }
  }

  /**
   * NIP-43: join the relays we authenticate to that speak it, with a ticket
   * `{ claim, proof? }`. Resolves to one `{ relay, ok, message }` per such
   * relay (`info:` welcome, `duplicate:` already a member, `restricted:`
   * refused); every pair is pulled again after an admission.
   */
  async function joinRelays(ticket) {
    if (closed) return [];
    const results = await joinWith(await poolUp, ticket);
    if (results.some((r) => r.ok)) resync().catch(() => {});
    return results;
  }

  /** NIP-43: ask the relays we authenticate to (that speak it) to revoke this key's access. */
  async function leaveRelays() {
    if (closed) return [];
    const p = await poolUp;
    const results = [];
    for (const { url } of await accessRelays()) results.push(await sendAccess(p, url, leaveRequestTemplate()));
    return results;
  }

  /**
   * NIP-43: a fresh claim from the first relay that mints one for us (kind
   * 28935, signed by the relay's NIP-11 `self`), targeted at `to` when given.
   * Null when no relay speaks NIP-43 or none will mint for this key.
   */
  async function requestClaim({ to = null } = {}) {
    if (closed) return null;
    const p = await poolReady;
    for (const { url, info } of await accessRelays()) {
      const filter = { kinds: [NIP43_INVITE_KIND], ...(to ? { '#p': [String(to).toLowerCase()] } : {}) };
      let events = [];
      try { events = await p.querySync([url], filter, { maxWait: syncTimeoutMs, ...authParams }); } catch { events = []; }
      const self = String(info.self).toLowerCase();
      const hit = events.find((e) => e && e.kind === NIP43_INVITE_KIND && String(e.pubkey).toLowerCase() === self && verifyEvent(e) && tagValue(e, 'claim'));
      if (hit) return { relay: url, claim: tagValue(hit, 'claim') };
    }
    return null;
  }

  /**
   * Sign as somebody else from here on — a login (`{ privateKey }` or
   * `{ remoteSigner }`) or a logout (`{}`: nothing to sign with, so a write
   * that reaches the transport unsigned stays local, nothing is projected and
   * no AUTH challenge is answered). A relay keeps the identity a connection
   * authenticated with, so on a change the authenticated relays are
   * reconnected: the next REQ or EVENT answers their challenge as the new key.
   */
  function setIdentity({ privateKey: sk = null, remoteSigner: rs = null } = {}) {
    if (closed) return;
    const next = rs ? rs.pubkey : sk ? getPublicKey(sk) : '';
    const changed = next !== pubkey;
    privateKey = rs ? null : sk || null;
    remoteSigner = rs || null;
    pubkey = next;
    projector.setKey(privateKey);
    const stale = relays.filter((url) => authsTo(url));
    if (!changed || !stale.length) return;
    authed.clear();
    closeLive();
    for (const st of pairs.values()) if (st.watchers > 0) st.freshAt = 0;
    poolUp.then((p) => {
      if (closed) return;
      dropLinks(p, stale);
      // Signed out with nothing but authenticated relays: there is nobody to
      // listen as. The next login fires the live REQ again.
      if (!pubkey && !authSigner && stale.length === relays.length) return;
      scheduleFire(0);
    }).catch(() => {});
  }

  return {
    get pubkey() { return pubkey; },
    setIdentity,
    relays: [...relays],
    joinRelays,
    leaveRelays,
    requestClaim,
    /** A relay's NIP-11 document, or null (cached once it answered). */
    relayInfo,
    /** Relays this transport answered a NIP-42 challenge for (normalised URLs). */
    authenticatedRelays: () => [...authed],
    /** Does the transport authenticate to this relay (NIP-42)? */
    authsTo: (url) => authsTo(url),
    publishWrite,
    publishEvents,
    subscribeRaw,
    /** One bounded relay query (REQ closed on EOSE) through the budget; [] once closed. */
    query,
    watch,
    projector,
    reverse,
    publishDelete,
    ensureSync,
    resync,
    /** Resend every event no relay has acknowledged yet; resolves to how many got through. */
    flushOutbox,
    /** Events published here that no relay has acknowledged (oldest first). */
    outboxList: () => store.outboxList(),
    outboxCount: () => store.outboxSize(),
    /** Test/diagnostic hook: number of (holon, lens) pairs ever pulled. */
    syncCount: () => pairs.size,
    /** Pairs currently held live by a watcher. */
    watchCount: () => [...pairs.values()].filter((s) => s.watchers > 0).length,
    /** Live REQs open per relay right now (0 when nothing is watched). */
    liveCount: () => Math.max(...[...links.values()].map((l) => l.subs.length)),
    /** Relays the live REQ is open on right now. */
    liveRelays: () => [...links.values()].filter((l) => l.subs.length).map((l) => l.url),
    /** Ask every connected relay for an answer now; the silent ones are dropped. */
    checkLinks,
    /** Whether every wire of a lens has been caught up from a relay that ANSWERED (a timeout or a refused connection is not a catch-up). */
    isSynced: (holon, lens) => !!pairs.get(pairKey(normHolon(holon), lens))?.wires.every((w) => w.synced),
    /**
     * Wait, at most `ms`, for every event published here to be taken by the
     * relays (or refused for good). Resolves to how many are still waiting;
     * those stay in the store's outbox for the next run.
     */
    async drain(ms = DRAIN_MS) {
      if (closed || (!store.outboxSize() && !outbox.inflight.size)) return store.outboxSize();
      let timer;
      const timeout = new Promise((r) => { timer = setTimeout(r, ms); });
      try { await Promise.race([flushOutbox(), timeout]); } catch { /* counted below */ } finally { clearTimeout(timer); }
      return store.outboxSize();
    },
    /**
     * Shut the transport. Writes still on their way are given `drainMs`
     * (default 5 s) to reach the relays first: `put` resolves once a record
     * is stored locally, so a script that writes and closes would otherwise
     * lose what it wrote, with an in-memory store, or leave it for the next
     * run. Pass `drainMs: 0` to close at once.
     */
    async close({ drainMs = DRAIN_MS } = {}) {
      if (!closed && drainMs > 0) {
        const left = await this.drain(drainMs);
        if (left) console.warn(`[nostr-transport] closing with ${left} event(s) no relay has taken yet; they stay in the outbox`);
      }
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      if (live.timer) clearTimeout(live.timer);
      live.timer = null;
      if (outbox.timer) clearTimeout(outbox.timer);
      outbox.timer = null;
      closeLive();
      raws.clear();
      reverse?.close();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', onOnline);
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      }
      pairs.clear();
      for (const run of waiting.splice(0)) run(); // drain: each sees `closed` and returns []
      poolReady.then((p) => { try { p.close(relays); } catch { /* ignore */ } }).catch(() => {});
    },
  };
}

export default { createRelayTransport, mergeFilters, authPredicate, authRelayOf, AUTH_KIND, GLOBAL_HOLON_TAG };
