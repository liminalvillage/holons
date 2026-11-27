// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The membership rule of a tenant's own relay, shared by the strfry write
// policy (write-policy.mjs) and the NIP-42/NIP-43 gateway (auth-gateway.mjs):
// who may write which event, and what a key that is not a member may read.
// Pure, apart from the two small file loaders. Self-contained on purpose: the
// strfry image carries only this file and write-policy.mjs.
//
//   - an event authored by a member key is accepted;
//   - NIP-46 (kind 24133) traffic of the tenant's signer is accepted from
//     anyone: an event authored by the signer, or one that `p`-tags it. A
//     browser's throwaway client key is not a member, but it must reach the
//     signer; it can do nothing else here;
//   - a NIP-17 gift wrap (kind 1059) is signed by a throwaway key by design,
//     so it is accepted when EVERY recipient (`p` tag) is a member — the
//     privacy grants (holons/grant DMs) travel this way;
//   - the relay's own NIP-43 events (13534 membership, 8000/8001 add/remove,
//     33534 roles, 28935 claims) are accepted only from the relay key;
//   - NIP-42 AUTH (22242) and the NIP-43 join/leave requests (28934/28936)
//     are answered by the gateway and never stored;
//   - everything else is refused with a `blocked:` reason (terminal for the
//     Holons transport, so a stranger's write is not retried forever).

import { readFileSync } from 'node:fs';

export const AUTH_KIND = 22242;
export const GIFT_WRAP_KIND = 1059;
export const NIP46_KIND = 24133;
export const NIP43_JOIN_KIND = 28934;
export const NIP43_INVITE_KIND = 28935;
export const NIP43_LEAVE_KIND = 28936;
/** Kinds only the relay's own key (NIP-11 `self`) publishes. */
export const RELAY_ONLY_KINDS = Object.freeze([13534, 8000, 8001, 33534, NIP43_INVITE_KIND]);

const HEX64 = /^[0-9a-f]{64}$/;
const lower = (v) => String(v ?? '').toLowerCase();
const pTags = (event) => (event?.tags ?? []).filter((t) => Array.isArray(t) && t[0] === 'p').map((t) => lower(t[1]));

/** Parse a key list: one hex pubkey per line, `#` comments and blanks ignored. */
export function parseKeyList(text) {
  const out = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const v = line.replace(/#.*/, '').trim().toLowerCase();
    if (HEX64.test(v)) out.add(v);
  }
  return out;
}

/** Read a key-list file (the bootstrap list); an empty set when it is missing — fail closed. */
export function loadKeyList(path) {
  try {
    return parseKeyList(readFileSync(path, 'utf8'));
  } catch {
    return new Set();
  }
}

/**
 * The gateway's state file, as the write policy needs it: the member keys
 * (`members`) and the relay's own key (`relay`). Empty when the file is
 * missing or torn — fail closed.
 */
export function loadMembership(path) {
  try {
    const state = JSON.parse(readFileSync(path, 'utf8'));
    const members = new Set((Array.isArray(state?.members) ? state.members : []).map(lower).filter((k) => HEX64.test(k)));
    const relay = HEX64.test(lower(state?.relay)) ? lower(state.relay) : null;
    return { members, relay };
  } catch {
    return { members: new Set(), relay: null };
  }
}

/** Is this NIP-46 traffic of the tenant signer (authored by it, or addressed to it)? */
export function isSignerTraffic(event, signer) {
  const s = lower(signer);
  if (!HEX64.test(s) || event?.kind !== NIP46_KIND) return false;
  return lower(event.pubkey) === s || pTags(event).includes(s);
}

/**
 * May this event be stored? Returns `''` to accept, or the NIP-01 OK reason
 * to refuse with. `signer` is the tenant signer's pubkey (SIGNER_PUBKEY),
 * `relay` the relay's own key.
 */
export function writeVerdict(event, allow, { signer, relay } = {}) {
  if (!event || typeof event !== 'object') return 'invalid: not an event';
  if (event.kind === AUTH_KIND) return 'invalid: AUTH events are not stored';
  if (event.kind === NIP43_JOIN_KIND || event.kind === NIP43_LEAVE_KIND) return 'invalid: NIP-43 requests are answered by the relay, not stored';
  const author = lower(event.pubkey);
  if (RELAY_ONLY_KINDS.includes(event.kind)) {
    return relay && author === lower(relay) ? '' : `blocked: only the relay publishes kind ${event.kind}`;
  }
  if (isSignerTraffic(event, signer)) return '';
  if (allow.has(author)) return '';
  if (event.kind === GIFT_WRAP_KIND) {
    const to = pTags(event);
    if (to.length && to.every((p) => allow.has(p))) return '';
  }
  return 'blocked: author is not a member of this relay';
}

/**
 * May a key that is NOT a member (or a connection that has not
 * authenticated, `pubkey` null) open this REQ? Only to read NIP-46 replies:
 * every filter asks for kind 24133 alone, names its recipients (`#p`), and
 * those are the authenticated key itself — or, before AUTH, only replies
 * authored by the signer. `''` allows it.
 */
export function guestReadVerdict(filters, { pubkey = null, signer } = {}) {
  const s = lower(signer);
  const why = pubkey ? 'restricted: this key is not a member of this relay' : 'auth-required: authenticate to read here';
  if (!HEX64.test(s) || !Array.isArray(filters) || !filters.length) return why;
  for (const f of filters) {
    if (!f || typeof f !== 'object') return why;
    const kinds = Array.isArray(f.kinds) ? f.kinds : [];
    if (!kinds.length || kinds.some((k) => k !== NIP46_KIND)) return why;
    const to = Array.isArray(f['#p']) ? f['#p'].map(lower) : [];
    if (!to.length) return why;
    if (pubkey) {
      if (to.some((p) => p !== lower(pubkey))) return why;
    } else {
      const authors = Array.isArray(f.authors) ? f.authors.map(lower) : [];
      if (!authors.length || authors.some((a) => a !== s)) return why;
    }
  }
  return '';
}
