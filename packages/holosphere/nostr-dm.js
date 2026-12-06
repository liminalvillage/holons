// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// NIP-17 private direct messages (NIP-59 gift wrap, NIP-44 encryption) over
// the active relay set. The relay sees only a kind-1059 wrap addressed to the
// recipient, signed by a throwaway key; sender, content and timing are
// hidden inside. Used by hosts for notifications. nostr-tools is loaded lazily (optional dep).
//
// What rides inside the wrap is a kind-14 chat message unless the caller names
// another `kind`. A chat app shows the member every kind-14 it unwraps, so
// what is not for reading (a key grant, privacy.js) travels as its own kind
// in the same envelope: NIP-59 wraps any event, and a client skips the kinds
// it does not know.

import { hexToBytes } from '@noble/hashes/utils';
import { finalizeEvent, generateSecretKey, getEventHash, verifyEvent } from 'nostr-tools/pure';
import { v2 as nip44 } from 'nostr-tools/nip44';
import { getPublicKey } from './nostr-events.js';
import { isRemoteSigner } from './remote-signer.js';

export const GIFT_WRAP_KIND = 1059;
export const DM_KIND = 14;

let nip17Ready = null;
function nip17() {
  if (!nip17Ready) nip17Ready = import('nostr-tools/nip17');
  return nip17Ready;
}
let nip59Ready = null;
function nip59() {
  if (!nip59Ready) nip59Ready = import('nostr-tools/nip59');
  return nip59Ready;
}

/** The rumor's tags: the caller's own first, then who it is for and its subject. */
const rumorTags = (recipientPubkey, subject, tags) => [
  ...(Array.isArray(tags) ? tags : []),
  ['p', recipientPubkey],
  ...(subject ? [['subject', subject]] : []),
];

// hexToBytes, not Buffer: this file ships in the browser bundle.
const toBytes = (k) => (typeof k === 'string' ? hexToBytes(k) : k);

export const SEAL_KIND = 13;
const TWO_DAYS = 2 * 24 * 60 * 60;
const nowSec = () => Math.round(Date.now() / 1000);
const randomNow = () => Math.round(nowSec() - Math.random() * TWO_DAYS);

/**
 * NIP-59 through a remote signer (NIP-46): the rumor and the kind-13 seal
 * are the sender's, so the signer encrypts the rumor (`nip44_encrypt`) and
 * signs the seal; the kind-1059 wrap is signed here by a throwaway key, as
 * NIP-59 says. The same shape as nostr-tools' `nip17.wrapEvent`.
 */
async function wrapWithSigner(signer, recipientPubkey, content, subject, kind = DM_KIND, tags = []) {
  const rumor = {
    created_at: Math.ceil(Date.now() / 1000),
    kind,
    tags: rumorTags(recipientPubkey, subject, tags),
    content,
    pubkey: signer.pubkey,
  };
  rumor.id = getEventHash(rumor);
  const seal = await signer.signEvent({
    kind: SEAL_KIND,
    content: await signer.nip44Encrypt(recipientPubkey, JSON.stringify(rumor)),
    created_at: randomNow(),
    tags: [],
  });
  if (!seal || seal.pubkey !== signer.pubkey) throw new Error('nostr-dm: the signer sealed as a different key');
  const wrapKey = generateSecretKey();
  return finalizeEvent({
    kind: GIFT_WRAP_KIND,
    content: nip44.encrypt(JSON.stringify(seal), nip44.utils.getConversationKey(wrapKey, recipientPubkey)),
    created_at: randomNow(),
    tags: [['p', recipientPubkey]],
  }, wrapKey);
}

/**
 * Open a wrap. The rumor inside is unsigned: what says who wrote it is the
 * kind-13 seal, so the seal's signature must hold and the rumor must be the
 * seal author's — a rumor naming any other key is somebody else's claim.
 * (nostr-tools' `nip17.unwrapEvent` only decrypts; it checks neither.)
 * `decrypt(peerPubkey, ciphertext)` is the recipient's NIP-44, by a local
 * key or through a remote signer.
 */
async function unwrap(decrypt, wrap) {
  const seal = JSON.parse(await decrypt(wrap.pubkey, wrap.content));
  if (!seal || seal.kind !== SEAL_KIND || !verifyEvent(seal)) return null;
  const rumor = JSON.parse(await decrypt(seal.pubkey, seal.content));
  if (!rumor || rumor.pubkey !== seal.pubkey) return null;
  return rumor;
}

/**
 * Wrap `content` for `recipientPubkey`. Returns the signed kind-1059 event.
 * `senderPrivateKey` is a secret key, or a remote signer (remote-signer.js).
 * `kind` is the kind of the event inside (a chat message by default) and
 * `tags` its own tags, ahead of the `p` and `subject` every one carries.
 */
export async function wrapDirectMessage({ senderPrivateKey, recipientPubkey, content, subject, kind = DM_KIND, tags = [] }) {
  if (isRemoteSigner(senderPrivateKey)) return wrapWithSigner(senderPrivateKey, recipientPubkey, content, subject, kind, tags);
  if (kind === DM_KIND && !tags?.length) {
    const { wrapEvent } = await nip17();
    return wrapEvent(toBytes(senderPrivateKey), { publicKey: recipientPubkey }, content, subject);
  }
  const { wrapEvent } = await nip59();
  return wrapEvent({ kind, content, tags: rumorTags(recipientPubkey, subject, tags) }, toBytes(senderPrivateKey), recipientPubkey);
}

/**
 * Unwrap a kind-1059 addressed to us → { content, sender, createdAt, subject, kind, rumor } or null.
 * `recipientPrivateKey` is a secret key, or a remote signer. `kinds` are the
 * kinds of inner event the caller reads: chat messages alone by default.
 */
export async function unwrapDirectMessage(wrap, recipientPrivateKey, { kinds = [DM_KIND] } = {}) {
  try {
    let decrypt;
    if (isRemoteSigner(recipientPrivateKey)) {
      decrypt = (peer, ciphertext) => recipientPrivateKey.nip44Decrypt(peer, ciphertext);
    } else {
      const sk = toBytes(recipientPrivateKey);
      decrypt = (peer, ciphertext) => nip44.decrypt(ciphertext, nip44.utils.getConversationKey(sk, peer));
    }
    const rumor = await unwrap(decrypt, wrap);
    if (!rumor || !kinds.includes(rumor.kind)) return null;
    const subject = (rumor.tags || []).find((t) => t[0] === 'subject')?.[1];
    return { content: rumor.content, sender: rumor.pubkey, createdAt: rumor.created_at, subject, kind: rumor.kind, rumor };
  } catch {
    return null;
  }
}

/** Send a DM through the sphere's active relay set. Resolves false without relays. */
export async function sendDirectMessage(holo, { privateKey, recipientPubkey, content, subject, kind, tags }) {
  if (!holo?.nostrRelays?.().length) return false;
  const wrap = await wrapDirectMessage({ senderPrivateKey: privateKey, recipientPubkey, content, subject, kind, tags });
  holo.publishNostrEvents(wrap);
  return true;
}

/**
 * Live-subscribe to DMs addressed to `privateKey`'s pubkey (a secret key or
 * a remote signer). `onMessage`
 * receives { content, sender, createdAt, subject, kind, wrapId }. `kinds`
 * are the kinds of inner event delivered (chat messages alone by default).
 * Returns close().
 */
export function subscribeDirectMessages(holo, privateKey, onMessage, { sinceSec = 7 * 24 * 3600, kinds } = {}) {
  if (!holo?.nostrRelays?.().length) return () => {};
  const pubkey = isRemoteSigner(privateKey) ? privateKey.pubkey : getPublicKey(toBytes(privateKey));
  const seen = new Set();
  const since = Math.max(0, Math.floor(Date.now() / 1000) - sinceSec);
  return holo.subscribeNostr({ kinds: [GIFT_WRAP_KIND], '#p': [pubkey], since }, (wrap) => {
    if (!wrap?.id || seen.has(wrap.id)) return;
    seen.add(wrap.id);
    if (seen.size > 5000) seen.delete(seen.values().next().value);
    unwrapDirectMessage(wrap, privateKey, kinds ? { kinds } : undefined).then((m) => { if (m) onMessage({ ...m, wrapId: wrap.id }); }).catch(() => {});
  });
}

export default { wrapDirectMessage, unwrapDirectMessage, sendDirectMessage, subscribeDirectMessages, GIFT_WRAP_KIND, DM_KIND };
