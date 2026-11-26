#!/usr/bin/env node
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// NIP-42 gateway in front of a tenant's strfry. strfry stores and serves
// events but does not gate REQs on AUTH, so this small proxy is the only
// public listener; strfry binds to localhost behind it.
//
//   - every connection gets ["AUTH", <challenge>] on open;
//   - ["AUTH", evt] is verified (kind 22242, this connection's challenge, this
//     relay's URL, created_at within 10 minutes, a valid signature, an
//     allow-listed key) and answered with OK;
//   - REQ / COUNT before a successful AUTH → CLOSED "auth-required:";
//   - EVENT before AUTH → OK false "auth-required:"; after AUTH the
//     membership rule (policy.mjs) decides, then strfry's own write policy
//     decides again (defence in depth);
//   - everything else is relayed verbatim both ways.
//
// Env: PORT (7778), UPSTREAM (ws://127.0.0.1:7777), RELAY_URL (the public
// wss:// URL clients connect to — the AUTH `relay` tag must match it),
// ALLOWLIST_FILE (./allowlist.txt, re-read on change).
//
// Needs `ws` and `nostr-tools` (npm i ws nostr-tools — see package.json).
// They are loaded only when this file runs as a program; as a module the
// caller hands them in (`deps`), so tests reuse the monorepo's copies.

import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AUTH_KIND, loadAllowList, writeVerdict } from './policy.mjs';

const AUTH_WINDOW_SEC = 600;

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

/** Why an AUTH event is refused, or '' when it is good. */
export function authVerdict(evt, { challenge, relayUrl, allow, verifyEvent, now = Math.floor(Date.now() / 1000) }) {
  if (!evt || evt.kind !== AUTH_KIND) return 'invalid: not a kind-22242 event';
  const tag = (n) => (evt.tags || []).find((t) => t[0] === n)?.[1];
  if (tag('challenge') !== challenge) return 'invalid: wrong challenge';
  if (!sameRelay(tag('relay') || '', relayUrl)) return 'invalid: wrong relay';
  if (Math.abs(now - Number(evt.created_at)) > AUTH_WINDOW_SEC) return 'invalid: stale';
  const { id, pubkey, kind, created_at, tags, content, sig } = evt;
  let ok = false;
  try { ok = verifyEvent({ id, pubkey, kind, created_at, tags, content, sig }); } catch { ok = false; }
  if (!ok) return 'invalid: bad signature';
  if (!allow().has(String(pubkey).toLowerCase())) return 'restricted: this key is not a member of this relay';
  return '';
}

/**
 * Start the gateway. `allow` is a Set, or a function returning the current
 * Set; `relayUrl` defaults to the listening address (tests). `deps` is
 * `{ WebSocket, WebSocketServer }` from `ws` and `verifyEvent` from
 * `nostr-tools/pure`.
 */
export function startGateway({ port = 7778, host = '0.0.0.0', upstream = 'ws://127.0.0.1:7777', relayUrl, allow, deps } = {}) {
  const { WebSocket, WebSocketServer, verifyEvent } = deps ?? {};
  if (!WebSocket || !WebSocketServer || !verifyEvent) throw new Error('auth-gateway: deps { WebSocket, WebSocketServer, verifyEvent } are required');
  const allowNow = typeof allow === 'function' ? allow : () => allow ?? new Set();
  const wss = new WebSocketServer({ port, host, maxPayload: 131072 });
  let publicUrl = relayUrl || '';

  wss.on('connection', (client) => {
    const challenge = randomBytes(16).toString('hex');
    let pubkey = null;
    const pending = [];
    const up = new WebSocket(upstream);
    const toUp = (msg) => (up.readyState === WebSocket.OPEN ? up.send(msg) : pending.push(msg));
    const send = (arr) => { if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(arr)); };

    up.on('open', () => { for (const m of pending.splice(0)) up.send(m); });
    up.on('message', (data) => { if (client.readyState === WebSocket.OPEN) client.send(data.toString()); });
    up.on('close', () => client.close());
    up.on('error', () => client.close());
    client.on('close', () => up.close());
    client.on('error', () => up.close());

    send(['AUTH', challenge]);

    client.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!Array.isArray(msg)) return;
      const [type, a] = msg;
      switch (type) {
        case 'AUTH': {
          const why = authVerdict(a, { challenge, relayUrl: publicUrl, allow: allowNow, verifyEvent });
          if (!why) pubkey = String(a.pubkey).toLowerCase();
          send(['OK', a?.id ?? '', !why, why]);
          return;
        }
        case 'REQ':
        case 'COUNT':
          if (!pubkey) { send(['CLOSED', a, 'auth-required: authenticate to read here']); return; }
          toUp(raw.toString());
          return;
        case 'EVENT': {
          if (!pubkey) { send(['OK', a?.id ?? '', false, 'auth-required: authenticate to publish here']); return; }
          if (!allowNow().has(pubkey)) { send(['OK', a?.id ?? '', false, 'restricted: this key is no longer a member']); return; }
          const why = writeVerdict(a, allowNow());
          if (why) { send(['OK', a?.id ?? '', false, why]); return; }
          toUp(raw.toString());
          return;
        }
        default:
          if (pubkey) toUp(raw.toString());
      }
    });
  });

  return new Promise((resolve) => {
    wss.on('listening', () => {
      const { port: actual } = wss.address();
      if (!publicUrl) publicUrl = `ws://127.0.0.1:${actual}`;
      resolve({
        url: publicUrl,
        port: actual,
        close: () => new Promise((r) => {
          for (const c of wss.clients) c.terminate();
          wss.close(() => r());
        }),
      });
    });
  });
}

// Run as a program.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.env.ALLOWLIST_FILE || fileURLToPath(new URL('./allowlist.txt', import.meta.url));
  let cached = loadAllowList(file);
  let mtime = 0;
  const allow = () => {
    try {
      const m = statSync(file).mtimeMs;
      if (m !== mtime) { mtime = m; cached = loadAllowList(file); }
    } catch { cached = new Set(); }
    return cached;
  };
  if (!process.env.RELAY_URL) {
    console.error('auth-gateway: RELAY_URL (the public wss:// URL) is required');
    process.exit(1);
  }
  const { WebSocket, WebSocketServer } = await import('ws');
  const { verifyEvent } = await import('nostr-tools/pure');
  const g = await startGateway({
    deps: { WebSocket, WebSocketServer, verifyEvent },
    port: Number(process.env.PORT || 7778),
    upstream: process.env.UPSTREAM || 'ws://127.0.0.1:7777',
    relayUrl: process.env.RELAY_URL,
    allow,
  });
  console.log(`auth-gateway: ${g.url} (listening on :${g.port}) → ${process.env.UPSTREAM || 'ws://127.0.0.1:7777'}`);
}
