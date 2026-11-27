#!/usr/bin/env node
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// NIP-42 + NIP-43 gateway in front of a tenant's strfry. strfry stores and
// serves events but neither gates REQs on AUTH nor speaks NIP-43, so this
// small proxy is the only public listener; strfry binds to localhost behind
// it.
//
// NIP-11  GET with `Accept: application/nostr+json` returns the relay
//         document: `self` (the relay key, RELAY_SECRET) and
//         supported_nips [1, 11, 42, 43, 70].
// NIP-42  every connection gets ["AUTH", <challenge>] on open; ["AUTH", evt]
//         is verified (kind 22242, this challenge, this relay's URL, ±10
//         minutes, a valid signature). Any key may authenticate; what it may
//         then do depends on membership (membership.mjs).
//           member      REQ / COUNT / EVENT as before (policy.mjs decides
//                       each EVENT, strfry's write policy decides again);
//           not member  only NIP-46 to the tenant signer (EVENT kind 24133
//                       authored by or `p`-tagging SIGNER_PUBKEY; REQ for
//                       24133 replies addressed to itself) and the NIP-43
//                       join/leave requests. Everything else is
//                       `restricted:`.
//         Before AUTH: EVENT 24133 to the signer, and REQ for the signer's
//         24133 replies (`authors` = the signer, `#p` given), pass; the rest is
//         `auth-required:`.
// NIP-43  kind 13534 (the member list, `-` + `member` tags) is signed by the
//         relay key and re-signed whenever membership changes, with kind
//         8000 / 8001 for each key added / removed. The gateway serves these
//         itself (as stored REQ results and live), so they never depend on
//         strfry's handling of NIP-70 protected events;
//         EVENT 28934 (join, `claim` tag, created_at ±5 min, sent by the
//         authenticated key) → OK true `info: welcome …` / `duplicate: …`,
//         or OK false `restricted: …`;
//         REQ for kind 28935 from a member whose rank may invite → one
//         relay-signed claim (optionally targeted: `#p`), then EOSE;
//         EVENT 28936 (leave, NIP-70 `-` tag, created_at ±5 min) → access
//         revoked, the connection closed.
// NIP-70  an event with the `-` tag is accepted only from the key that
//         authenticated this connection.
//
// Membership is folded from the tenant's holons' `_members` logs, read over
// the gateway's own connection to strfry, plus NIP-43 joins, plus a static
// bootstrap list; persisted to MEMBERSHIP_FILE for the write policy.
//
// Env: PORT (7778), UPSTREAM (ws://127.0.0.1:7777), RELAY_URL (the public
// wss:// URL clients connect to — the AUTH `relay` tag must match it),
// RELAY_SECRET (hex: the relay's own key, NIP-11 `self`), SIGNER_PUBKEY (the
// tenant's NIP-46 signer), BOOTSTRAP_FILE (./bootstrap.txt, re-read on
// change), MEMBERSHIP_FILE (./state/membership.json), MEMBER_HOLONS (comma
// list of holon ids whose `_members` seat relay members; default: holons
// founded by a bootstrap key), HOLONS_NAMESPACE (only that namespace's `n`
// tag counts), CLAIM_TTL_DAYS (30), RELAY_NAME.
//
// Needs `ws` (and, through packages/holosphere, `nostr-tools` and
// `@noble/*`) — see package.json and the Dockerfile. As a module the caller
// hands `ws` in (`deps`), so tests reuse the monorepo's copy.

import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AUTH_KIND, NIP43_INVITE_KIND, NIP43_JOIN_KIND, NIP43_LEAVE_KIND, guestReadVerdict, isSignerTraffic, loadKeyList, writeVerdict } from './policy.mjs';
import { createMembership } from './membership.mjs';
import { eventToItem, generateSecretKey, getPublicKey, signEvent, verifyEvent as hsVerifyEvent } from '../../packages/holosphere/nostr-events.js';
import {
  NIP43_ADD_KIND, NIP43_MEMBERS_KIND, NIP43_REMOVE_KIND, REQUEST_WINDOW_SEC,
  isProtected, mintClaim, tagValue, verifyClaim, verifyClaimProof,
} from '../../packages/holosphere/relay-access.js';

const AUTH_WINDOW_SEC = 600;
const HEX64 = /^[0-9a-f]{64}$/;
const lower = (v) => String(v ?? '').toLowerCase();

/** NIP-01 filter match (ids, authors, kinds, since, until, #tags). */
export function matchesFilter(f, evt) {
  if (!f || typeof f !== 'object') return false;
  if (Array.isArray(f.ids) && !f.ids.includes(evt.id)) return false;
  if (Array.isArray(f.authors) && !f.authors.map(lower).includes(evt.pubkey)) return false;
  if (Array.isArray(f.kinds) && !f.kinds.includes(evt.kind)) return false;
  if (f.since && evt.created_at < f.since) return false;
  if (f.until && evt.created_at > f.until) return false;
  for (const key of Object.keys(f)) {
    if (key[0] !== '#' || !Array.isArray(f[key])) continue;
    const have = evt.tags.filter((t) => t[0] === key.slice(1)).map((t) => t[1]);
    if (!f[key].some((w) => have.includes(w))) return false;
  }
  return true;
}
const nowSec = () => Math.floor(Date.now() / 1000);

/** `wss://Host:443/` and `wss://host` name the same relay. */
export function sameRelay(a, b) {
  const norm = (u) => {
    try {
      const x = new URL(String(u).trim());
      const port = x.port && !((x.protocol === 'wss:' && x.port === '443') || (x.protocol === 'ws:' && x.port === '80')) ? `:${x.port}` : '';
      return `${x.protocol}//${x.hostname.toLowerCase()}${port}${x.pathname.replace(/\/+$/, '')}`;
    } catch {
      return String(u).trim().replace(/\/+$/, '').toLowerCase();
    }
  };
  return norm(a) === norm(b);
}

/** Why an AUTH event is refused, or '' when it is good. Membership is decided per message, not here. */
export function authVerdict(evt, { challenge, relayUrl, verifyEvent = hsVerifyEvent, now = nowSec() }) {
  if (!evt || evt.kind !== AUTH_KIND) return 'invalid: not a kind-22242 event';
  const tag = (n) => (evt.tags || []).find((t) => t[0] === n)?.[1];
  if (tag('challenge') !== challenge) return 'invalid: wrong challenge';
  if (!sameRelay(tag('relay') || '', relayUrl)) return 'invalid: wrong relay';
  if (Math.abs(now - Number(evt.created_at)) > AUTH_WINDOW_SEC) return 'invalid: stale';
  if (!verified(evt, verifyEvent)) return 'invalid: bad signature';
  return '';
}

function verified(evt, verifyEvent = hsVerifyEvent) {
  if (!evt || typeof evt !== 'object') return false;
  const { id, pubkey, kind, created_at, tags, content, sig } = evt;
  try { return !!verifyEvent({ id, pubkey, kind, created_at, tags, content, sig }); } catch { return false; }
}

/** Does this REQ ask only for relay-minted claims (kind 28935)? */
const asksForClaims = (filters) => filters.length > 0 && filters.every((f) => Array.isArray(f?.kinds) && f.kinds.length > 0 && f.kinds.every((k) => k === NIP43_INVITE_KIND));

/** The NIP-11 relay information document. */
export function relayInfo({ relayPubkey, name, signerPubkey }) {
  return {
    name: name || 'Holons tenant relay',
    description: 'A members-only relay of one Holons organisation. NIP-42 AUTH is required; access is granted through NIP-43 claims.',
    self: relayPubkey,
    supported_nips: [1, 11, 42, 43, 70],
    software: 'holons-tenant-relay',
    version: '1',
    limitation: { auth_required: true, restricted_writes: true, max_message_length: 131072 },
    ...(signerPubkey ? { signer: signerPubkey } : {}),
  };
}

/**
 * Start the gateway.
 *
 * `bootstrap` is a Set or a function returning the current Set of static
 * member keys; `relaySecret` the relay key (generated when absent — tests
 * only: claims die with it); `relayUrl` defaults to the listening address.
 * `genesisAuthorities` are the genesis rule's Telegram authorities
 * (HOLONS_GENESIS_AUTHORITIES, holosphere genesis.js). `deps` is `{ WebSocket, WebSocketServer }` from `ws`.
 */
export function startGateway({
  port = 7778, host = '0.0.0.0', upstream = 'ws://127.0.0.1:7777', relayUrl, deps,
  bootstrap, relaySecret, signerPubkey, stateFile, holons, namespace, name,
  genesisAuthorities = [], claimTtlSec = 30 * 86400, verbose = false,
} = {}) {
  const { WebSocket, WebSocketServer } = deps ?? {};
  if (!WebSocket || !WebSocketServer) throw new Error('auth-gateway: deps { WebSocket, WebSocketServer } are required');
  const relaySk = relaySecret || generateSecretKey();
  const relayPubkey = getPublicKey(relaySk);
  const signer = HEX64.test(lower(signerPubkey)) ? lower(signerPubkey) : null;
  const bootstrapNow = typeof bootstrap === 'function' ? bootstrap : () => bootstrap ?? new Set();
  const log = (...a) => { if (verbose) console.log('[auth-gateway]', ...a); };
  let publicUrl = relayUrl || '';
  let closing = false;

  /** Live client connections: socket → { pubkey }. */
  const conns = new Map();

  // ---- membership + its feed to and from strfry ------------------------------

  const sync = { ws: null, timer: null, attempts: 0, eosed: false, refold: null };

  // The relay's own NIP-43 events: the newest 13534 and the recent 8000/8001.
  const own = { members: null, changes: [] };
  const MAX_CHANGES = 1000;
  /** Hand a relay event to every member connection whose open REQ matches it. */
  function emit(evt) {
    for (const [sock, c] of conns) {
      if (!c.pubkey || !membership.isMember(c.pubkey) || sock.readyState !== WebSocket.OPEN) continue;
      for (const [subId, filters] of c.subs) {
        if (filters.some((f) => matchesFilter(f, evt))) sock.send(JSON.stringify(['EVENT', subId, evt]));
      }
    }
  }
  const relayEvent = (kind, tags) => signEvent({ kind, created_at: nowSec(), tags, content: '' }, relaySk);
  function publishMembers(list) {
    own.members = relayEvent(NIP43_MEMBERS_KIND, [['-'], ...list.map((k) => ['member', k])]);
    emit(own.members);
  }
  function publishChange(kind, key) {
    const evt = relayEvent(kind, [['-'], ['p', key]]);
    own.changes.push(evt);
    if (own.changes.length > MAX_CHANGES) own.changes.splice(0, own.changes.length - MAX_CHANGES);
    emit(evt);
  }
  /** The relay's own events a REQ's filters match, as stored results. */
  function ownMatches(filters) {
    const all = [...(own.members ? [own.members] : []), ...own.changes];
    return all.filter((e) => filters.some((f) => matchesFilter(f, e)));
  }

  const membership = createMembership({
    bootstrap: bootstrapNow,
    stateFile,
    relayPubkey,
    signerPubkey: signer,
    holons,
    namespace,
    authorities: genesisAuthorities,
    onChange: ({ added, removed, members }) => {
      log('membership +', added.length, '−', removed.length);
      for (const k of added) publishChange(NIP43_ADD_KIND, k);
      for (const k of removed) publishChange(NIP43_REMOVE_KIND, k);
      publishMembers(members);
      // A key that is no longer a member keeps nothing open here — including
      // a connection that authenticated as it and then as another key: the
      // subscriptions it opened as a member would otherwise keep streaming.
      const gone = new Set(removed);
      for (const [sock, c] of conns) {
        if ([...c.keys].some((k) => gone.has(k))) {
          try { sock.send(JSON.stringify(['NOTICE', 'restricted: this key is no longer a member of this relay'])); } catch { /* closing */ }
          sock.close(4003, 'membership revoked');
        }
      }
    },
  });

  function scheduleRefold(delay = 50) {
    if (!sync.eosed || sync.refold) return;
    sync.refold = setTimeout(() => { sync.refold = null; membership.fold(); }, delay);
  }

  function connectSync() {
    if (closing) return;
    const ws = new WebSocket(upstream);
    sync.ws = ws;
    ws.on('open', () => {
      sync.attempts = 0;
      const filter = { kinds: [30078], '#l': ['_members'], ...(namespace ? { '#n': [namespace] } : {}) };
      ws.send(JSON.stringify(['REQ', 'holons-members', filter]));
    });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!Array.isArray(msg)) return;
      if (msg[0] === 'EVENT' && msg[1] === 'holons-members') {
        if (verified(msg[2]) && membership.ingest(msg[2])) scheduleRefold();
      } else if (msg[0] === 'EOSE' && msg[1] === 'holons-members') {
        sync.eosed = true;
        membership.fold();
        if (!own.members) publishMembers([...membership.allow()].sort());
      }
    });
    ws.on('close', () => {
      if (closing) return;
      const delay = [500, 1000, 2000, 5000, 10000][Math.min(sync.attempts++, 4)];
      sync.timer = setTimeout(connectSync, delay);
    });
    ws.on('error', () => { /* close follows */ });
  }

  // ---- NIP-43 requests -------------------------------------------------------

  function joinVerdict(evt, pubkey) {
    if (!verified(evt)) return [false, 'invalid: bad signature'];
    const author = lower(evt.pubkey);
    if (!pubkey || pubkey !== author) return [false, 'auth-required: authenticate as the joining key first'];
    if (Math.abs(nowSec() - Number(evt.created_at)) > REQUEST_WINDOW_SEC) return [false, 'invalid: a join request must be created now'];
    if (membership.isMember(author)) return [true, 'duplicate: you are already a member of this relay.'];
    const claim = tagValue(evt, 'claim');
    if (!claim) return [false, 'restricted: that is an invalid invite code.'];
    const v = verifyClaim(claim, relayPubkey);
    if (!v.ok) return [false, v.reason === 'expired' ? 'restricted: that invite code is expired.' : 'restricted: that is an invalid invite code.'];
    const rec = membership.claim(v.claim.nonce);
    if (!rec) return [false, 'restricted: that is an invalid invite code.'];
    if (rec.usedBy && rec.usedBy !== author) return [false, 'restricted: that invite code has already been used.'];
    // A claim speaks for the key that asked for it: once that key may no
    // longer invite (removed, demoted), its unspent claims admit nobody — or
    // an offboarded manager could come back with codes minted beforehand.
    if (!rec.usedBy && !membership.mayInvite(rec.by)) return [false, 'restricted: that invite code was withdrawn.'];
    const to = v.claim.to;
    if (to && to !== author && !verifyClaimProof(claim, author, tagValue(evt, 'proof'), to)) {
      return [false, 'restricted: that invite code is for another key.'];
    }
    membership.join(author, v.claim.nonce);
    log('joined', author.slice(0, 8));
    return [true, `info: welcome to ${publicUrl}!`];
  }

  /**
   * A `_members` genesis for a holon this relay already knows a founder of
   * is refused: readers fold the EARLIEST genesis, and `created_at` is the
   * author's to pick, so a backdated one would re-found the holon.
   */
  function genesisVerdict(evt) {
    if (evt.kind !== 30078 || tagValue(evt, 'l') !== '_members') return '';
    if (namespace && tagValue(evt, 'n') !== namespace) return '';
    let item = null;
    try { item = eventToItem(evt); } catch { item = null; }
    if (item?.op !== 'genesis') return '';
    const holon = tagValue(evt, 'h');
    if (!holon) return '';
    // The genesis rule every reader applies (holosphere genesis.js): a
    // self-certifying id or a pubkey holon names its founder.
    if (!membership.mayFound(holon, evt.pubkey)) return 'blocked: this key cannot found this holon (its id names another founder)';
    if (!membership.ready()) return 'restricted: membership is still loading; try again shortly';
    const founder = membership.genesisOf(holon);
    if (founder && founder !== lower(evt.pubkey)) return 'blocked: this holon already has a founder';
    return '';
  }

  function leaveVerdict(evt, pubkey) {
    if (!verified(evt)) return [false, 'invalid: bad signature'];
    const author = lower(evt.pubkey);
    if (!pubkey || pubkey !== author) return [false, 'auth-required: authenticate as the leaving key first'];
    if (!isProtected(evt)) return [false, 'invalid: a leave request needs the NIP-70 "-" tag'];
    if (Math.abs(nowSec() - Number(evt.created_at)) > REQUEST_WINDOW_SEC) return [false, 'invalid: a leave request must be created now'];
    if (membership.isBootstrap(author)) return [false, 'restricted: this key is on the relay bootstrap list; the operator removes it there'];
    if (!membership.isMember(author)) return [true, 'duplicate: you are not a member of this relay.'];
    return [true, 'info: your access to this relay is revoked.'];
  }

  function mintFor(pubkey, filters) {
    const target = filters.map((f) => (Array.isArray(f['#p']) ? f['#p'][0] : null)).find((p) => HEX64.test(lower(p)));
    const to = target ? lower(target) : null;
    const now = nowSec();
    const claim = mintClaim({ relaySecretKey: relaySk, to, ttlSec: claimTtlSec, now });
    const parts = claim.split('.');
    membership.recordClaim(parts[2], { by: pubkey, to, exp: Number(parts[3]) });
    const tags = [['-'], ['claim', claim], ...(to ? [['p', to]] : []), ['expiration', parts[3]]];
    return signEvent({ kind: NIP43_INVITE_KIND, created_at: now, tags, content: '' }, relaySk);
  }

  // ---- the public listener ---------------------------------------------------

  const server = createServer((req, res) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    if (String(req.headers.accept || '').includes('application/nostr+json')) {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/nostr+json' });
      res.end(JSON.stringify(relayInfo({ relayPubkey, name, signerPubkey: signer })));
      return;
    }
    res.writeHead(200, { ...cors, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Holons tenant relay. Connect with a Nostr client over WebSocket.\n');
  });
  const wss = new WebSocketServer({ server, maxPayload: 131072 });

  wss.on('connection', (client) => {
    const challenge = randomBytes(16).toString('hex');
    const conn = { pubkey: null, keys: new Set(), subs: new Map() };
    conns.set(client, conn);
    const pending = [];
    const up = new WebSocket(upstream);
    const toUp = (msg) => (up.readyState === WebSocket.OPEN ? up.send(msg) : pending.push(msg));
    const send = (arr) => { if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(arr)); };

    up.on('open', () => { for (const m of pending.splice(0)) up.send(m); });
    up.on('message', (data) => { if (client.readyState === WebSocket.OPEN) client.send(data.toString()); });
    up.on('close', () => client.close());
    up.on('error', () => client.close());
    client.on('close', () => { conns.delete(client); up.close(); });
    client.on('error', () => up.close());

    send(['AUTH', challenge]);

    client.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!Array.isArray(msg)) return;
      const [type, a] = msg;
      const member = !!conn.pubkey && membership.isMember(conn.pubkey);
      switch (type) {
        case 'AUTH': {
          const why = authVerdict(a, { challenge, relayUrl: publicUrl });
          if (!why) { conn.pubkey = lower(a.pubkey); conn.keys.add(conn.pubkey); }
          send(['OK', a?.id ?? '', !why, why]);
          return;
        }
        case 'REQ': {
          const filters = msg.slice(2);
          if (asksForClaims(filters)) {
            if (!conn.pubkey) { send(['CLOSED', a, 'auth-required: authenticate to request a claim']); return; }
            if (!membership.mayInvite(conn.pubkey)) { send(['CLOSED', a, 'restricted: your role cannot invite to this relay']); return; }
            send(['EVENT', a, mintFor(conn.pubkey, filters)]);
            send(['EOSE', a]);
            return;
          }
          if (!member) {
            const why = guestReadVerdict(filters, { pubkey: conn.pubkey, signer });
            if (why) { send(['CLOSED', a, why]); return; }
          } else {
            conn.subs.set(a, filters);
            for (const e of ownMatches(filters)) send(['EVENT', a, e]);
          }
          toUp(raw.toString());
          return;
        }
        case 'CLOSE':
          conn.subs.delete(a);
          toUp(raw.toString());
          return;
        case 'COUNT':
          if (!conn.pubkey) { send(['CLOSED', a, 'auth-required: authenticate to read here']); return; }
          if (!member) { send(['CLOSED', a, 'restricted: this key is not a member of this relay']); return; }
          toUp(raw.toString());
          return;
        case 'EVENT': {
          const evt = a;
          const id = evt?.id ?? '';
          if (!evt || typeof evt !== 'object') { send(['OK', id, false, 'invalid: not an event']); return; }
          if (evt.kind === NIP43_JOIN_KIND) {
            const [ok, why] = joinVerdict(evt, conn.pubkey);
            send(['OK', id, ok, why]);
            return;
          }
          if (evt.kind === NIP43_LEAVE_KIND) {
            const [ok, why] = leaveVerdict(evt, conn.pubkey);
            send(['OK', id, ok, why]);
            if (ok && why.startsWith('info:')) membership.leave(conn.pubkey); // closes this connection
            return;
          }
          if (isProtected(evt) && (!conn.pubkey || conn.pubkey !== lower(evt.pubkey))) {
            send(['OK', id, false, 'auth-required: this event may only be published by its author']);
            return;
          }
          if (!member) {
            // NIP-46 to the signer is the one thing a non-member may send.
            if (isSignerTraffic(evt, signer)) { toUp(raw.toString()); return; }
            send(['OK', id, false, conn.pubkey ? 'restricted: this key is not a member of this relay' : 'auth-required: authenticate to publish here']);
            return;
          }
          const why = writeVerdict(evt, membership.allow(), { signer, relay: relayPubkey }) || genesisVerdict(evt);
          if (why) { send(['OK', id, false, why]); return; }
          toUp(raw.toString());
          return;
        }
        default:
          if (conn.pubkey) toUp(raw.toString());
      }
    });
  });

  connectSync();

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const { port: actual } = server.address();
      if (!publicUrl) publicUrl = `ws://127.0.0.1:${actual}`;
      resolve({
        url: publicUrl,
        port: actual,
        relayPubkey,
        membership,
        /** Resolves once the first `_members` fold from strfry has completed. */
        ready: async (timeoutMs = 10000) => {
          const end = Date.now() + timeoutMs;
          while (!membership.ready() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
          return membership.ready();
        },
        close: () => new Promise((r) => {
          closing = true;
          if (sync.timer) clearTimeout(sync.timer);
          if (sync.refold) clearTimeout(sync.refold);
          try { sync.ws?.terminate(); } catch { /* ignore */ }
          for (const c of wss.clients) c.terminate();
          wss.close(() => server.close(() => r()));
        }),
      });
    });
  });
}

// Run as a program.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.env.BOOTSTRAP_FILE || fileURLToPath(new URL('./bootstrap.txt', import.meta.url));
  let cached = loadKeyList(file);
  let mtime = 0;
  const bootstrap = () => {
    try {
      const m = statSync(file).mtimeMs;
      if (m !== mtime) { mtime = m; cached = loadKeyList(file); }
    } catch { cached = new Set(); }
    return cached;
  };
  if (!process.env.RELAY_URL) {
    console.error('auth-gateway: RELAY_URL (the public wss:// URL) is required');
    process.exit(1);
  }
  if (!/^[0-9a-f]{64}$/i.test(process.env.RELAY_SECRET || '')) {
    console.error('auth-gateway: RELAY_SECRET (64 hex: the relay key, NIP-11 `self`) is required');
    process.exit(1);
  }
  const { WebSocket, WebSocketServer } = await import('ws');
  const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
  const g = await startGateway({
    deps: { WebSocket, WebSocketServer },
    port: Number(process.env.PORT || 7778),
    upstream: process.env.UPSTREAM || 'ws://127.0.0.1:7777',
    relayUrl: process.env.RELAY_URL,
    relaySecret: process.env.RELAY_SECRET.toLowerCase(),
    signerPubkey: process.env.SIGNER_PUBKEY,
    stateFile: process.env.MEMBERSHIP_FILE || fileURLToPath(new URL('./state/membership.json', import.meta.url)),
    holons: list(process.env.MEMBER_HOLONS),
    namespace: process.env.HOLONS_NAMESPACE || null,
    genesisAuthorities: list(process.env.HOLONS_GENESIS_AUTHORITIES),
    claimTtlSec: Number(process.env.CLAIM_TTL_DAYS || 30) * 86400,
    name: process.env.RELAY_NAME,
    bootstrap,
  });
  // The bootstrap list changes without a restart: settle when it does.
  setInterval(() => { const before = mtime; bootstrap(); if (mtime !== before) g.membership.refresh(); }, 5000).unref();
  console.log(`auth-gateway: ${g.url} (listening on :${g.port}, relay key ${g.relayPubkey}) → ${process.env.UPSTREAM || 'ws://127.0.0.1:7777'}`);
}
