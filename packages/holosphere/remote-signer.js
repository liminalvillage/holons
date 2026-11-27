// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Remote signers: an identity whose secret key lives elsewhere (a NIP-46
// bunker, a NIP-07 extension, a hardware key). HoloSphere takes one as
// `config.signer` instead of `privateKey`:
//
//   {
//     pubkey: '<64-hex>',                                // known up front
//     signEvent(template)           → Promise<Event>,    // NIP-46 sign_event
//     nip44Encrypt(peer, plaintext)  → Promise<string>,  // NIP-46 nip44_encrypt
//     nip44Decrypt(peer, ciphertext) → Promise<string>,  // NIP-46 nip44_decrypt
//   }
//
// Every path that needs the key goes through it: signed writes and
// tombstones, `_members` ops, append-only logs, NIP-42 AUTH, the privacy
// vault (self-sealed records are NIP-44 to one's own pubkey, so a remote
// `nip44_encrypt(self)` is byte-compatible with the local seal), and NIP-17
// key grants. Standard-kind projections are not signed remotely.

const HEX64 = /^[0-9a-f]{64}$/;

/** Does `x` look like a remote signer? */
export function isRemoteSigner(x) {
  return !!x && typeof x === 'object' && !(x instanceof Uint8Array)
    && typeof x.signEvent === 'function' && typeof x.pubkey === 'string';
}

/** Validate a remote signer; returns it. */
export function assertRemoteSigner(x) {
  if (!isRemoteSigner(x)) throw new Error('signer: expected { pubkey, signEvent, nip44Encrypt, nip44Decrypt }');
  if (!HEX64.test(x.pubkey)) throw new Error('signer: pubkey must be lowercase 64-hex');
  for (const m of ['nip44Encrypt', 'nip44Decrypt']) {
    if (typeof x[m] !== 'function') throw new Error(`signer: ${m} is required`);
  }
  return x;
}

/**
 * Have the remote signer sign `template` and check it signed as itself: a
 * signer answering for another key would put foreign events in our store.
 */
export async function signRemote(signer, template) {
  const event = await signer.signEvent({
    kind: template.kind,
    created_at: template.created_at,
    tags: template.tags,
    content: template.content,
  });
  if (!event || event.pubkey !== signer.pubkey) {
    throw new Error('signer: the remote signer signed as a different key');
  }
  return event;
}

export default { isRemoteSigner, assertRemoteSigner, signRemote };
