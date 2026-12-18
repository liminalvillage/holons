// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A passkey as one more way into a Holons ID account.
//
// A passkey derives a Nostr key of its own (`deriveNostrKeyFromEntropy`,
// context "passkey"): the same on every device the passkey syncs to, and
// never stored anywhere. Alone, that key IS an identity. Here it is only a
// proof: an account (email, Google, Telegram… in front, its own key in the
// vault) names the passkey's key as a sign-in, and from then on a request
// signed by that key opens the account on a device, with no code and no
// provider round trip.
//
//   link   the account's key signs "this passkey may open me", the
//          passkey's key signs "I am to open that account". Both: nobody
//          can put a passkey on an account they do not hold, nor point
//          someone else's passkey at an account of their own.
//   open   the passkey's key signs a request naming the device key the
//          account's key is to be sealed to (`sealReleasedKey`): an answer
//          replayed or intercepted opens for nobody else.
//
// The proofs are NIP-98 events (kind 27235) bound to the service's URL, with
// one more tag each. This file builds the unsigned events (the caller signs
// with whatever holds the key) and checks them; who may link and what is
// released is `@holons/auth-server` passkey.ts.
//
// FROZEN: the sign-in spelling `passkey:<pubkey>` and the tag names.

import { finalizeEvent, type Event, type EventTemplate } from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils';
import { buildAuthEventTemplate, verifyAuthEvent } from './nip98.js';

const HEX64 = /^[0-9a-f]{64}$/;

const sign = (t: EventTemplate, privateKeyHex: string): Event => {
  if (!HEX64.test(privateKeyHex)) throw new Error('a 64-hex private key is required');
  return finalizeEvent(t, hexToBytes(privateKeyHex));
};

/** The sign-in a passkey's key is, on an account: `passkey:<pubkey hex>`. */
export function passkeySignIn(pubkey: string): string {
  const p = String(pubkey ?? '').toLowerCase();
  if (!HEX64.test(p)) throw new Error('passkeySignIn: a 64-hex pubkey is required');
  return `passkey:${p}`;
}

/** The key of a `passkey:<pubkey>` sign-in; null for anything else. */
export function parsePasskeySignIn(signIn: unknown): string | null {
  const m = /^passkey:([0-9a-f]{64})$/.exec(String(signIn ?? ''));
  return m ? m[1] : null;
}

export function isPasskeySignIn(signIn: unknown): signIn is string {
  return parsePasskeySignIn(signIn) !== null;
}

const tagOf = (event: unknown, name: string): string | undefined => {
  const tags = (event as { tags?: unknown })?.tags;
  if (!Array.isArray(tags)) return undefined;
  const hit = tags.find((t) => Array.isArray(t) && t[0] === name);
  return typeof hit?.[1] === 'string' ? hit[1] : undefined;
};

// ── Link ─────────────────────────────────────────────────────────────────

/**
 * The two events of a link, unsigned: `account` for the account's key,
 * `passkey` for the passkey's. `url` is the service's link address.
 */
export function passkeyLinkTemplates(
  target: { url: string; accountPubkey: string; passkeyPubkey: string },
  now?: number,
): { account: EventTemplate; passkey: EventTemplate } {
  const a = String(target.accountPubkey ?? '').toLowerCase();
  const p = String(target.passkeyPubkey ?? '').toLowerCase();
  if (!HEX64.test(a) || !HEX64.test(p)) throw new Error('passkeyLinkTemplates: two 64-hex pubkeys are required');
  if (a === p) throw new Error('passkeyLinkTemplates: a passkey that is the account key needs no link');
  const base = () => buildAuthEventTemplate({ url: target.url, method: 'POST' }, now);
  const account = base();
  account.tags.push(['passkey', p]);
  const passkey = base();
  passkey.tags.push(['account', a]);
  return { account, passkey };
}

/** Build and sign both events of a link, where both keys are at hand. */
export function signPasskeyLink(
  target: { url: string; accountPubkey: string; passkeyPubkey: string },
  keys: { account: string; passkey: string },
  now?: number,
): { account: Event; passkey: Event } {
  const t = passkeyLinkTemplates(target, now);
  return { account: sign(t.account, keys.account), passkey: sign(t.passkey, keys.passkey) };
}

export type PasskeyLinkVerdict =
  | { ok: true; accountPubkey: string; passkeyPubkey: string; ids: [string, string] }
  | { ok: false; reason: string };

/** Check the two signed events of a link against the URL they were made for. */
export function verifyPasskeyLink(
  proofs: { account?: unknown; passkey?: unknown },
  target: { url: string },
  opts: { maxAgeS?: number; now?: number } = {},
): PasskeyLinkVerdict {
  const at = { url: target.url, method: 'POST' };
  const a = verifyAuthEvent(proofs?.account, at, opts);
  if (!a.ok) return { ok: false, reason: `account: ${a.reason}` };
  const p = verifyAuthEvent(proofs?.passkey, at, opts);
  if (!p.ok) return { ok: false, reason: `passkey: ${p.reason}` };
  if (a.pubkey === p.pubkey) return { ok: false, reason: 'same-key' };
  if (tagOf(proofs.account, 'passkey') !== p.pubkey) return { ok: false, reason: 'account names another passkey' };
  if (tagOf(proofs.passkey, 'account') !== a.pubkey) return { ok: false, reason: 'passkey names another account' };
  return {
    ok: true,
    accountPubkey: a.pubkey,
    passkeyPubkey: p.pubkey,
    ids: [String((proofs.account as { id: string }).id), String((proofs.passkey as { id: string }).id)],
  };
}

// ── Open ─────────────────────────────────────────────────────────────────

/**
 * The event a passkey's key signs to open its account on a device, unsigned.
 * `clientPubkey` is the key the device made for the answer; `clientId` the
 * app asking.
 */
export function passkeyOpenTemplate(
  target: { url: string; clientId: string; clientPubkey: string },
  now?: number,
): EventTemplate {
  const c = String(target.clientPubkey ?? '').toLowerCase();
  if (!HEX64.test(c)) throw new Error('passkeyOpenTemplate: a 64-hex client pubkey is required');
  if (!target.clientId) throw new Error('passkeyOpenTemplate: a client id is required');
  const t = buildAuthEventTemplate({ url: target.url, method: 'POST' }, now);
  t.tags.push(['client', c], ['client_id', target.clientId]);
  return t;
}

/** Build and sign an open request with the passkey's key. */
export function signPasskeyOpen(
  target: { url: string; clientId: string; clientPubkey: string },
  passkeyPrivateKeyHex: string,
  now?: number,
): Event {
  return sign(passkeyOpenTemplate(target, now), passkeyPrivateKeyHex);
}

export type PasskeyOpenVerdict =
  | { ok: true; passkeyPubkey: string; id: string }
  | { ok: false; reason: string };

/** Check a signed open request: made for this URL, this app and this device key. */
export function verifyPasskeyOpen(
  proof: unknown,
  target: { url: string; clientId: string; clientPubkey: string },
  opts: { maxAgeS?: number; now?: number } = {},
): PasskeyOpenVerdict {
  const v = verifyAuthEvent(proof, { url: target.url, method: 'POST' }, opts);
  if (!v.ok) return v;
  if (tagOf(proof, 'client') !== String(target.clientPubkey ?? '').toLowerCase()) return { ok: false, reason: 'wrong-client-key' };
  if (tagOf(proof, 'client_id') !== target.clientId) return { ok: false, reason: 'wrong-client' };
  if (v.pubkey === tagOf(proof, 'client')) return { ok: false, reason: 'same-key' };
  return { ok: true, passkeyPubkey: v.pubkey, id: String((proof as { id: string }).id) };
}
