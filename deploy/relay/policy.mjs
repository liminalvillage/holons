// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The membership rule of a tenant's own relay, shared by the strfry write
// policy (write-policy.mjs) and the NIP-42 gateway (auth-gateway.mjs): who
// may write which event. Pure — no I/O but the allow-list file loader.
//
//   - an event authored by an allow-listed key is accepted;
//   - a NIP-17 gift wrap (kind 1059) is signed by a throwaway key by design,
//     so it is accepted when EVERY recipient (`p` tag) is allow-listed — the
//     privacy grants (holons/grant DMs) travel this way;
//   - a NIP-42 AUTH event (kind 22242) is never stored;
//   - everything else is refused with a `blocked:` reason (terminal for the
//     Holons transport, so a stranger's write is not retried forever).

import { readFileSync } from 'node:fs';

export const AUTH_KIND = 22242;
export const GIFT_WRAP_KIND = 1059;

const HEX64 = /^[0-9a-f]{64}$/;

/** Parse an allow-list: one hex pubkey per line, `#` comments and blanks ignored. */
export function parseAllowList(text) {
  const out = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const v = line.replace(/#.*/, '').trim().toLowerCase();
    if (HEX64.test(v)) out.add(v);
  }
  return out;
}

/** Read an allow-list file (an empty set when it is missing — fail closed). */
export function loadAllowList(path) {
  try {
    return parseAllowList(readFileSync(path, 'utf8'));
  } catch {
    return new Set();
  }
}

/**
 * May this event be stored? Returns `''` to accept, or the NIP-01 OK reason
 * to refuse with.
 */
export function writeVerdict(event, allow) {
  if (!event || typeof event !== 'object') return 'invalid: not an event';
  if (event.kind === AUTH_KIND) return 'invalid: AUTH events are not stored';
  const author = String(event.pubkey ?? '').toLowerCase();
  if (allow.has(author)) return '';
  if (event.kind === GIFT_WRAP_KIND) {
    const to = (event.tags ?? []).filter((t) => t[0] === 'p').map((t) => String(t[1] ?? '').toLowerCase());
    if (to.length && to.every((p) => allow.has(p))) return '';
  }
  return 'blocked: author is not a member of this relay';
}
