// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * A chat bot's one source of keys: its participants' member keys and the
 * server key its link codes are MACed under, both from the deployment's key
 * custody (`custodyFromEnv`, the only reader of NOSTR_DERIVATION_SECRET) —
 * the same custody the web, the kiosk and the Telegram bot use, so
 * KEY_CUSTODY and rotation mean the same thing on every surface.
 *
 * Member keys are needed synchronously (the roster sync maps ids to pubkeys
 * inline), so a custody that cannot derive without waiting (a KMS) is
 * refused here for now, like on the Telegram bot.
 */
import {
  chatLinkSecret,
  chatLoginSealKey,
  chatMemberSubject,
  custodyFromEnv,
  type ChatSurface,
  type EnvLike,
} from '@holons/core/auth';
import { signerFromSecretKey, type NostrSigner } from '@holons/core/holosphere';

export interface ChatKeys {
  /** The pubkey a participant's account id derives on this surface. */
  memberPubkey(memberId: string): string;
  /**
   * A signer for a participant's member key — the same derivation as
   * `memberPubkey`, so `memberSigner(id).pubkey === memberPubkey(id)`. The
   * secret lives only inside the signer's closure.
   */
  memberSigner(memberId: string): NostrSigner;
  /**
   * The signer of a member pubkey this process derived earlier through
   * `memberPubkey` (every acting member is: their actor id IS that pubkey),
   * or null for a pubkey it never derived — a tool acting for an unknown key
   * must fail closed, never sign as somebody else.
   */
  signerForPubkey(pubkey: string): NostrSigner | null;
  /**
   * The server key link codes are MACed under (`linkCodeId`), shared by
   * every chat bot of the deployment so a code made on one redeems on another.
   */
  linkSecret: string;
  /**
   * The key sign-in confirmations are sealed with (`login <code>`, core
   * auth chat-login): the web server opens them with the same custody.
   */
  loginSealKey: Uint8Array;
}

/** Null when the deployment has no custody (no NOSTR_DERIVATION_SECRET). */
export async function chatKeys(
  surface: ChatSurface,
  env: EnvLike = process.env
): Promise<ChatKeys | null> {
  const kind = (env.KEY_CUSTODY || 'env').trim().toLowerCase();
  if (kind === 'signer') {
    throw new Error(
      `KEY_CUSTODY=signer is not supported on the ${surface} bot: it derives member keys, and the signer cannot.`
    );
  }
  const custody = custodyFromEnv(env);
  if (!custody) return null;
  const sync = custody.deriveKeySync?.bind(custody);
  if (!sync) {
    throw new Error(
      `KEY_CUSTODY=${kind} is not supported on the ${surface} bot yet: its roster sync cannot wait for a KMS`
    );
  }
  // Derived keys never change while the process lives: derive each once.
  // Only pubkeys are cached (and which participant each belongs to);
  // secrets are re-derived per signer and never stored here.
  const cache = new Map<string, string>();
  const byPubkey = new Map<string, string>();
  const memberPubkey = (memberId: string): string => {
    const subject = chatMemberSubject(surface, memberId);
    let hit = cache.get(subject.subject);
    if (!hit) {
      hit = sync(subject).publicKey;
      cache.set(subject.subject, hit);
      byPubkey.set(hit.toLowerCase(), subject.subject);
      if (cache.size > 10000) {
        const oldest = cache.keys().next().value as string;
        byPubkey.delete(String(cache.get(oldest)).toLowerCase());
        cache.delete(oldest);
      }
    }
    return hit;
  };
  const memberSigner = (memberId: string): NostrSigner => {
    return signerFromSecretKey(
      sync(chatMemberSubject(surface, memberId)).privateKey
    );
  };
  const signerForPubkey = (pubkey: string): NostrSigner | null => {
    const memberId = byPubkey.get(String(pubkey ?? '').toLowerCase());
    if (!memberId) return null;
    const signer = memberSigner(memberId);
    // Belt and braces: the derivation must give back the very key asked for.
    return signer.pubkey.toLowerCase() === pubkey.toLowerCase() ? signer : null;
  };
  // Same secret as the Telegram bot's (`chatLinkSecret`): link codes (group
  // and personal) issued here redeem there, and the other way round.
  const linkSecret = await chatLinkSecret(custody);
  const loginSealKey = await chatLoginSealKey(custody);
  return {
    memberPubkey,
    memberSigner,
    signerForPubkey,
    linkSecret,
    loginSealKey,
  };
}
