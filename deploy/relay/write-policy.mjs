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
// The rule is policy.mjs (members only; gift wraps to members). Events the
// operator imports (`strfry import`, sourceType "Import") are accepted.
// The allow-list file (ALLOWLIST_FILE, default ./allowlist.txt) is re-read
// when it changes — no restart to seat or unseat a key.

import { createInterface } from 'node:readline';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadAllowList, writeVerdict } from './policy.mjs';

const FILE = process.env.ALLOWLIST_FILE || fileURLToPath(new URL('./allowlist.txt', import.meta.url));

let allow = loadAllowList(FILE);
let mtime = 0;
function current() {
  try {
    const m = statSync(FILE).mtimeMs;
    if (m !== mtime) { mtime = m; allow = loadAllowList(FILE); }
  } catch {
    allow = new Set(); // file gone: nobody writes (fail closed)
  }
  return allow;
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
  const why = req.sourceType === 'Import' ? '' : writeVerdict(req.event, current());
  process.stdout.write(`${JSON.stringify(why ? { id, action: 'reject', msg: why } : { id, action: 'accept' })}\n`);
});
