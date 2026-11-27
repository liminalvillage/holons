#!/usr/bin/env node
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// strfry write-policy plugin for a tenant's own relay (strfry.conf:
// relay.writePolicy.plugin). strfry writes one JSON request per line on
// stdin and expects one JSON verdict per line on stdout:
//
//   in : {"type":"new","event":{…},"receivedAt":…,"sourceType":"IP4","sourceInfo":"…"}
//   out: {"id":"<event id>","action":"accept"|"reject","msg":"<reason>"}
//
// The rule is policy.mjs. The members are the gateway's state file
// (MEMBERSHIP_FILE, default ./state/membership.json: the `_members` fold,
// NIP-43 joins and the relay key) plus the static bootstrap list
// (BOOTSTRAP_FILE, default ./bootstrap.txt). Both are re-read when they
// change. SIGNER_PUBKEY admits the tenant signer's NIP-46 traffic. Events the
// operator imports (`strfry import`, sourceType "Import") are accepted.

import { createInterface } from 'node:readline';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadKeyList, loadMembership, writeVerdict } from './policy.mjs';

const BOOTSTRAP = process.env.BOOTSTRAP_FILE || fileURLToPath(new URL('./bootstrap.txt', import.meta.url));
const MEMBERSHIP = process.env.MEMBERSHIP_FILE || fileURLToPath(new URL('./state/membership.json', import.meta.url));
const SIGNER = String(process.env.SIGNER_PUBKEY || '').toLowerCase() || undefined;

/** A file read again only when its mtime moves; `empty` when it is gone (fail closed). */
function watched(path, load, empty) {
  let value = load(path);
  let mtime = 0;
  return () => {
    try {
      const m = statSync(path).mtimeMs;
      if (m !== mtime) { mtime = m; value = load(path); }
    } catch {
      value = empty();
    }
    return value;
  };
}

const bootstrap = watched(BOOTSTRAP, loadKeyList, () => new Set());
const membership = watched(MEMBERSHIP, loadMembership, () => ({ members: new Set(), relay: null }));

function current() {
  const { members, relay } = membership();
  return { allow: new Set([...bootstrap(), ...members]), relay };
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const id = req?.event?.id ?? '';
  if (req?.type !== 'new') {
    process.stdout.write(`${JSON.stringify({ id, action: 'reject', msg: 'error: unexpected request' })}\n`);
    return;
  }
  let why = '';
  if (req.sourceType !== 'Import') {
    const { allow, relay } = current();
    why = writeVerdict(req.event, allow, { signer: SIGNER, relay });
  }
  process.stdout.write(`${JSON.stringify(why ? { id, action: 'reject', msg: why } : { id, action: 'accept' })}\n`);
});
