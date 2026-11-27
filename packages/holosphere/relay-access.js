// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// NIP-43 relay access — the pure half shared by the tenant relay gateway
// (deploy/relay/auth-gateway.mjs) and the client transport
// (relay-transport.js). No I/O.
//
// A relay admits a key through a CLAIM (an invite code) carried in a
// kind-28934 join request. Claims here are minted by the relay itself
// (kind 28935, signed by the relay's NIP-11 `self` key) and are
// self-verifying:
//
//   h43.1.<nonce>.<expires-unix>.<target|0>.<schnorr sig by the relay key>
//
// A claim may be TARGETED at a key T. A join by T itself needs nothing more
// (its own signature proves it). A join by another key K must carry a
// `proof` tag: T's Schnorr signature over sha256("holons-relay-claim-proof-
// v1:<claim>:<K>"). That is how an organization invite (core/org) rides on a
// claim: the invite's one-off key is the target, the invite token signs the
// proof for whoever redeems it, and the claim in the link is useless
// without the token.

import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils';

/** NIP-43 kinds. */
export const NIP43_ROLE_KIND = 33534;
export const NIP43_MEMBERS_KIND = 13534;
export const NIP43_ADD_KIND = 8000;
export const NIP43_REMOVE_KIND = 8001;
export const NIP43_JOIN_KIND = 28934;
export const NIP43_INVITE_KIND = 28935;
export const NIP43_LEAVE_KIND = 28936;
/** NIP-46 remote signing requests and responses. */
export const NIP46_KIND = 24133;

/** "now, plus or minus a few minutes" (NIP-43) for join and leave requests. */
export const REQUEST_WINDOW_SEC = 300;

const CLAIM_PREFIX = 'h43';
const CLAIM_VERSION = '1';
const CLAIM_DOMAIN = 'holons-relay-claim-v1';
const PROOF_DOMAIN = 'holons-relay-claim-proof-v1';
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

const toBytes = (sk) => (typeof sk === 'string' ? hexToBytes(sk) : sk);

function claimBody(nonce, exp, to) {
  return `${CLAIM_PREFIX}.${CLAIM_VERSION}.${nonce}.${exp}.${to || '0'}`;
}

/** Mint a claim with the relay's secret key. `to` (hex pubkey) targets it; `ttlSec` sets its life. */
export function mintClaim({ relaySecretKey, to = null, ttlSec = 30 * 86400, now = Math.floor(Date.now() / 1000), nonce } = {}) {
  if (!relaySecretKey) throw new Error('mintClaim: the relay secret key is required');
  const target = to ? String(to).toLowerCase() : null;
  if (target && !HEX64.test(target)) throw new Error('mintClaim: the target is not a hex pubkey');
  const n = nonce || bytesToHex(randomBytes(16));
  const exp = Math.floor(now + ttlSec);
  const body = claimBody(n, exp, target);
  const sig = bytesToHex(schnorr.sign(sha256(utf8ToBytes(`${CLAIM_DOMAIN}:${body}`)), toBytes(relaySecretKey)));
  return `${body}.${sig}`;
}

/** The parts of a claim, or null when it is not one (signature unchecked). */
export function readClaim(claim) {
  const parts = String(claim ?? '').trim().split('.');
  if (parts.length !== 6 || parts[0] !== CLAIM_PREFIX || parts[1] !== CLAIM_VERSION) return null;
  const [, , nonce, expRaw, to, sig] = parts;
  if (!/^[0-9a-f]{32}$/.test(nonce) || !/^\d{1,12}$/.test(expRaw) || !HEX128.test(sig)) return null;
  if (to !== '0' && !HEX64.test(to)) return null;
  return { nonce, exp: Number(expRaw), to: to === '0' ? null : to, sig, body: claimBody(nonce, expRaw, to === '0' ? null : to) };
}

/**
 * Check a claim against the relay key that must have minted it.
 * Returns `{ ok: true, claim }` or `{ ok: false, reason: 'invalid' | 'expired' }`.
 */
export function verifyClaim(claim, relayPubkey, now = Math.floor(Date.now() / 1000)) {
  const c = readClaim(claim);
  if (!c) return { ok: false, reason: 'invalid' };
  let good = false;
  try { good = schnorr.verify(c.sig, sha256(utf8ToBytes(`${CLAIM_DOMAIN}:${c.body}`)), String(relayPubkey).toLowerCase()); } catch { good = false; }
  if (!good) return { ok: false, reason: 'invalid' };
  if (c.exp <= now) return { ok: false, reason: 'expired' };
  return { ok: true, claim: c };
}

/** The 32 bytes a target key signs to let `joiner` use a claim aimed at it. */
export function claimProofDigest(claim, joiner) {
  return sha256(utf8ToBytes(`${PROOF_DOMAIN}:${String(claim).trim()}:${String(joiner).toLowerCase()}`));
}

/** Sign a claim proof with the target's secret key (hex or bytes). */
export function signClaimProof(claim, joiner, targetSecretKey) {
  return bytesToHex(schnorr.sign(claimProofDigest(claim, joiner), toBytes(targetSecretKey)));
}

/** Does `proof` show the claim's target lets `joiner` use it? */
export function verifyClaimProof(claim, joiner, proof, target) {
  if (!HEX128.test(String(proof ?? '')) || !HEX64.test(String(target ?? ''))) return false;
  try { return schnorr.verify(String(proof), claimProofDigest(claim, joiner), String(target)); } catch { return false; }
}

/** The unsigned kind-28934 join request for a ticket `{ claim, proof? }`. */
export function joinRequestTemplate({ claim, proof } = {}, created_at = Math.floor(Date.now() / 1000)) {
  const tags = [['-'], ['claim', String(claim)]];
  if (proof) tags.push(['proof', String(proof)]);
  return { kind: NIP43_JOIN_KIND, created_at, tags, content: '' };
}

/** The unsigned kind-28936 leave request. */
export function leaveRequestTemplate(created_at = Math.floor(Date.now() / 1000)) {
  return { kind: NIP43_LEAVE_KIND, created_at, tags: [['-']], content: '' };
}

/** The NIP-11 document URL of a relay (`wss://h/p` → `https://h/p`). */
export function relayInfoUrl(relayUrl) {
  return String(relayUrl ?? '').trim().replace(/^ws(s?):\/\//i, (_, s) => `http${s}://`);
}

/** Does a NIP-11 document advertise NIP-43 (and name the relay's `self` key)? */
export function supportsNip43(info) {
  const nips = Array.isArray(info?.supported_nips) ? info.supported_nips.map(Number) : [];
  return nips.includes(43) && HEX64.test(String(info?.self ?? '').toLowerCase());
}

/** The value of the first tag named `name`. */
export function tagValue(event, name) {
  return (event?.tags ?? []).find((t) => Array.isArray(t) && t[0] === name)?.[1];
}

/** Does the event carry the NIP-70 `-` (protected) tag? */
export function isProtected(event) {
  return (event?.tags ?? []).some((t) => Array.isArray(t) && t.length === 1 && t[0] === '-');
}

export default {
  NIP43_ROLE_KIND, NIP43_MEMBERS_KIND, NIP43_ADD_KIND, NIP43_REMOVE_KIND, NIP43_JOIN_KIND, NIP43_INVITE_KIND, NIP43_LEAVE_KIND, NIP46_KIND,
  REQUEST_WINDOW_SEC, mintClaim, readClaim, verifyClaim, claimProofDigest, signClaimProof, verifyClaimProof,
  joinRequestTemplate, leaveRequestTemplate, relayInfoUrl, supportsNip43, tagValue, isProtected,
};
