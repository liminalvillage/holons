/**
 * Minimal in-process Nostr relay (NIP-01 subset) for the persistence spike.
 *
 * Implements just enough of the relay protocol to prove the round-trip:
 *   - ["EVENT", evt]                  -> store, reply ["OK", id, true, ""]
 *   - ["REQ", subId, ...filters]      -> stream matches, then ["EOSE", subId]
 *   - ["CLOSE", subId]
 * Supports filters: ids, authors, kinds, since, until, limit, and #<tag>.
 * Honors NIP-33 parameterized-replaceable (kinds 30000-39999): keeps one event
 * per (pubkey, kind, d-tag), newest created_at wins.
 *
 * Like strfry it caps concurrent REQs per connection (`maxSubsPerConnection`,
 * default unlimited here): past the cap the REQ is dropped with a NOTICE
 * `ERROR: too many concurrent REQs` and never answered — exactly how a client
 * that over-subscribes goes deaf in production. `openSubs()`, `rejected()`
 * and `reqCount()` let a test assert the budget a client keeps.
 *
 * NIP-42 (`auth` option) — the shape of a tenant's own relay (deploy/relay/):
 *   - every connection gets ["AUTH", challenge] on open;
 *   - ["AUTH", evt] is checked (kind 22242, this challenge, this relay, a
 *     fresh created_at, a valid signature) and answered with OK;
 *   - `auth.read` → a REQ before AUTH is CLOSED with `auth-required:`;
 *   - `auth.write` → an EVENT before AUTH is refused with `auth-required:`;
 *   - `auth.allow` (pubkeys) → an authenticated key not on the list is
 *     `restricted:`, and an EVENT whose AUTHOR is not on it is `blocked:`;
 *   - `auth.whitelist` (pubkeys) → rnostr's `pubkey_whitelist`: any key may
 *     AUTH, but an EVENT or REQ on a connection whose AUTHED key is not on
 *     the list is `restricted: pubkey not in whitelist` (before AUTH,
 *     `auth-required:`). The author of the event is not looked at.
 *     `admit(pubkey)` adds a key while the relay runs — an admin approving it.
 *
 * rnostr (a belfry's community relay) — two rules a client must survive:
 *   - `maxLimit` → a filter's `limit` is clamped to it without a word, and a
 *     filter with none gets it (rnostr `limitation.max_limit`, 300 on a
 *     belfry). The relay then also serves its NIP-11 document over HTTP with
 *     `limitation.max_limit`, unless `advertiseLimit: false`;
 *   - `dTagFirstOnly` → an addressable event's identifier is its `d` tag only
 *     when that is `tags[0]`, else the empty string (rnostr <= 0.4.9).
 *
 * In production this role is played by a real relay (e.g. strfry) — same wire
 * protocol, durable storage, backups. This file is ONLY for the spike.
 */

import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { verifyEvent } from 'nostr-tools/pure';
import { randomBytes } from 'node:crypto';

const AUTH_KIND = 22242;
const AUTH_WINDOW_SEC = 600;

const isReplaceable = (k) => k >= 30000 && k < 40000;
const dTag = (evt) => (evt.tags.find((t) => t[0] === 'd') || [])[1] || '';
const firstDTag = (evt) => (evt.tags[0]?.[0] === 'd' ? evt.tags[0][1] || '' : '');

function matches(filter, evt) {
  if (filter.ids && !filter.ids.includes(evt.id)) return false;
  if (filter.authors && !filter.authors.includes(evt.pubkey)) return false;
  if (filter.kinds && !filter.kinds.includes(evt.kind)) return false;
  if (filter.since && evt.created_at < filter.since) return false;
  if (filter.until && evt.created_at > filter.until) return false;
  for (const key of Object.keys(filter)) {
    if (key[0] !== '#') continue;
    const name = key.slice(1);
    const want = filter[key];
    const have = evt.tags.filter((t) => t[0] === name).map((t) => t[1]);
    if (!want.some((w) => have.includes(w))) return false;
  }
  return true;
}

export function startRelay({ port = 0, maxSubsPerConnection = Infinity, auth = null, maxLimit = Infinity, advertiseLimit = true, dTagFirstOnly = false } = {}) {
  const replKey = (evt) => `${evt.pubkey}:${evt.kind}:${dTagFirstOnly ? firstDTag(evt) : dTag(evt)}`;
  const events = new Map();       // id -> event
  const replaceable = new Map();  // replKey -> id (for NIP-33)
  const subs = new Map();         // ws -> Map(subId -> filters[])
  let rejected = 0;               // REQs dropped over the cap
  let reqCount = 0;               // REQ messages ever received
  let peakSubs = 0;               // most subs open on one connection at once

  // With a cap the relay also answers HTTP: its NIP-11 document.
  const http = Number.isFinite(maxLimit)
    ? createServer((req, res) => {
        if (!advertiseLimit || !String(req.headers.accept || '').includes('application/nostr+json')) { res.writeHead(404).end(); return; }
        res.writeHead(200, { 'Content-Type': 'application/nostr+json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ name: 'mini-relay', limitation: { max_limit: maxLimit } }));
      })
    : null;
  const wss = new WebSocketServer(http ? { server: http } : { port });
  if (http) http.listen(port);
  const allow = auth?.allow ? new Set(auth.allow.map((k) => String(k).toLowerCase())) : null;
  const whitelist = auth?.whitelist ? new Set(auth.whitelist.map((k) => String(k).toLowerCase())) : null;
  /** rnostr's `pubkey_whitelist` verdict for this connection, or ''. */
  const shut = (conn) => (!whitelist ? ''
    : !conn.pubkey ? 'auth-required: NIP-42 auth required'
    : whitelist.has(conn.pubkey) ? '' : 'restricted: pubkey not in whitelist');
  const authLog = [];             // { pubkey, ok, reason } per AUTH received
  let relayUrl = '';              // set once listening

  /** NIP-42 check of an AUTH event against this connection's challenge. */
  function checkAuth(evt, challenge) {
    if (!evt || evt.kind !== AUTH_KIND) return 'invalid: not a kind-22242 event';
    const tagOf = (n) => (evt.tags || []).find((t) => t[0] === n)?.[1];
    if (tagOf('challenge') !== challenge) return 'invalid: wrong challenge';
    const r = String(tagOf('relay') || '').replace(/\/+$/, '');
    if (r !== relayUrl.replace(/\/+$/, '')) return 'invalid: wrong relay';
    if (Math.abs(Math.floor(Date.now() / 1000) - evt.created_at) > AUTH_WINDOW_SEC) return 'invalid: stale';
    if (!verifyEvent({ ...evt })) return 'invalid: bad signature';
    if (allow && !allow.has(evt.pubkey)) return 'restricted: this key is not a member of this relay';
    return '';
  }

  wss.on('connection', (ws) => {
    subs.set(ws, new Map());
    const conn = { challenge: auth ? randomBytes(16).toString('hex') : null, pubkey: null };
    if (auth) ws.send(JSON.stringify(['AUTH', conn.challenge]));

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const [type, ...rest] = msg;

      if (type === 'AUTH' && auth) {
        const evt = rest[0];
        const why = checkAuth(evt, conn.challenge);
        authLog.push({ pubkey: evt?.pubkey, ok: !why, reason: why });
        if (!why) { conn.pubkey = evt.pubkey; ws._authed = true; }
        ws.send(JSON.stringify(['OK', evt?.id, !why, why]));
        return;
      }

      if (type === 'EVENT') {
        const evt = rest[0];
        if (auth?.write && !conn.pubkey) {
          ws.send(JSON.stringify(['OK', evt.id, false, 'auth-required: authenticate to publish here']));
          return;
        }
        if (allow && !allow.has(evt.pubkey)) {
          ws.send(JSON.stringify(['OK', evt.id, false, 'blocked: author is not a member of this relay']));
          return;
        }
        if (shut(conn)) {
          ws.send(JSON.stringify(['OK', evt.id, false, shut(conn)]));
          return;
        }
        if (isReplaceable(evt.kind)) {
          const rk = replKey(evt);
          const prevId = replaceable.get(rk);
          if (prevId) {
            const prev = events.get(prevId);
            if (prev && prev.created_at > evt.created_at) {
              ws.send(JSON.stringify(['OK', evt.id, true, 'duplicate: older than stored']));
              return;
            }
            events.delete(prevId);
          }
          replaceable.set(rk, evt.id);
        }
        events.set(evt.id, evt);
        ws.send(JSON.stringify(['OK', evt.id, true, '']));
        // fan out to live subscriptions
        for (const [sock, sm] of subs) {
          if (sock.readyState !== sock.OPEN) continue;
          if (auth?.read && !sock._authed) continue;
          for (const [subId, filters] of sm) {
            if (filters.some((f) => matches(f, evt))) {
              sock.send(JSON.stringify(['EVENT', subId, evt]));
            }
          }
        }
        return;
      }

      if (type === 'REQ') {
        reqCount++;
        const subId = rest[0];
        const filters = rest.slice(1);
        if (auth?.read && !conn.pubkey) {
          ws.send(JSON.stringify(['CLOSED', subId, 'auth-required: authenticate to read here']));
          return;
        }
        if (shut(conn)) {
          ws.send(JSON.stringify(['CLOSED', subId, shut(conn)]));
          return;
        }
        const sm = subs.get(ws);
        if (!sm.has(subId) && sm.size >= maxSubsPerConnection) {
          rejected++;
          ws.send(JSON.stringify(['NOTICE', 'ERROR: too many concurrent REQs']));
          return;
        }
        sm.set(subId, filters);
        if (sm.size > peakSubs) peakSubs = sm.size;
        const out = [];
        for (const evt of events.values()) {
          if (filters.some((f) => matches(f, evt))) out.push(evt);
        }
        // NIP-01: with `limit`, the newest events are returned (newest first);
        // otherwise the stored set in chronological order.
        const limit = Math.min(maxLimit, ...filters.map((f) => (f.limit > 0 ? f.limit : Infinity)));
        if (Number.isFinite(limit)) {
          out.sort((a, b) => (b.created_at - a.created_at) || (a.id < b.id ? 1 : -1));
          out.length = Math.min(out.length, limit);
        } else {
          out.sort((a, b) => a.created_at - b.created_at);
        }
        for (const evt of out) ws.send(JSON.stringify(['EVENT', subId, evt]));
        ws.send(JSON.stringify(['EOSE', subId]));
        return;
      }

      if (type === 'CLOSE') {
        subs.get(ws)?.delete(rest[0]);
      }
    });

    ws.on('close', () => subs.delete(ws));
  });

  return new Promise((resolve) => {
    wss.on('listening', () => {
      const actualPort = wss.address().port;
      relayUrl = `ws://127.0.0.1:${actualPort}`;
      resolve({
        url: `ws://127.0.0.1:${actualPort}`,
        port: actualPort,
        count: () => events.size,
        events: () => Array.from(events.values()),
        /** Subscriptions open right now, summed over every connection. */
        openSubs: () => [...subs.values()].reduce((n, sm) => n + sm.size, 0),
        /** Most subscriptions one connection has had open at once. */
        peakSubs: () => peakSubs,
        /** REQs dropped over `maxSubsPerConnection`. */
        rejected: () => rejected,
        /** REQ messages received in total. */
        reqCount: () => reqCount,
        /** NIP-42 AUTH events received: `{ pubkey, ok, reason }` each. */
        auths: () => authLog.slice(),
        /** Add a key to `auth.whitelist` while the relay runs. */
        admit: (pubkey) => { whitelist?.add(String(pubkey).toLowerCase()); },
        close: () =>
          new Promise((r) => {
            // `wss.close` waits for every client to hang up — a lingering
            // pool socket (e.g. a SimplePool that published here but tracks
            // a different relayList) would stall teardown forever. Terminate
            // clients first, and keep a deadline as a belt-and-braces.
            for (const ws of wss.clients) { try { ws.terminate(); } catch { /* ignore */ } }
            wss.close(() => r());
            if (http) { http.closeAllConnections?.(); http.close(); }
            setTimeout(r, 2000).unref?.();
          }),
      });
    });
  });
}
