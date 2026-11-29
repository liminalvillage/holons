// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Session → what the client receives: the identity, and for custodial
// sign-ins (Telegram, email, OIDC) EITHER
//   - derived custody (community): the per-user signing key derived by the
//     server's KeyCustody, or
//   - signer custody (org): only the pubkey and the tenant signer's bunker
//     pubkey; the browser then gets a client key authorized by the signer
//     (POST /api/auth/signer) and never sees the user key.
// Key-based sessions get no key (the browser holds it).

import {
  planKeyRotation,
  signerSubjectId,
  type AuthIdentity,
  type CustodialSubject,
  type KeyCustody,
  type KeyRotationPlan,
  type RotatingCustody,
  type SignerControlClient,
} from "@holons/core/auth";
import type { SessionIdentity } from "./session.js";
import type { TelegramProfile } from "./telegram-oidc.js";

export interface SessionResponse {
  /** Telegram profile (Telegram sessions only — the client treats it as such). */
  user: TelegramProfile | null;
  identity: AuthIdentity;
  nostrPublicKey?: string;
  nostrPrivateKey?: string;
  /** Public keys earlier custody generations gave this subject (rotation). */
  rotation?: { keyId: string; previous: KeyRotationPlan["previous"] };
  /** Signer custody: connect to this bunker with a session client key. */
  signer?: { pubkey: string };
  /** Policy bits the signed-in UI must honour. */
  policy: { allowKeyExport: boolean; custodialOnly: boolean };
}

/** The custody subject of a session, or null for key-based sessions. */
export function custodialSubjectOf(
  identity: SessionIdentity,
): CustodialSubject | null {
  if (identity.kind === "telegram")
    return { provider: "telegram", subject: identity.profile.id };
  if (identity.kind === "custodial")
    return { provider: identity.provider, subject: identity.subject };
  return null;
}

function labelOf(identity: SessionIdentity): string | undefined {
  if (identity.kind === "telegram") {
    const p = identity.profile;
    return p.username ? `@${p.username}` : p.first_name;
  }
  if (identity.kind === "custodial")
    return (
      identity.profile.email ?? identity.profile.name ?? identity.providerId
    );
  return undefined;
}

export async function buildSessionResponse(
  identity: SessionIdentity,
  opts: {
    custody: KeyCustody | null;
    policy: { allowKeyExport: boolean; custodialOnly: boolean };
    /** Signer custody (org): the key lives in the tenant NIP-46 signer. */
    signer?: SignerControlClient | null;
    signerPubkey?: string | null;
  },
): Promise<SessionResponse> {
  const policy = {
    allowKeyExport: opts.policy.allowKeyExport,
    custodialOnly: opts.policy.custodialOnly,
  };
  if (identity.kind === "key") {
    return {
      user: null,
      identity: { provider: identity.provider, pubkey: identity.pubkey },
      policy,
    };
  }
  const subject = custodialSubjectOf(identity)!;
  if (opts.signer) {
    // The signer creates a random key for a new subject (or holds the
    // migrated one); only the pubkey comes back.
    const { pubkey } = await opts.signer.ensure(signerSubjectId(subject));
    return {
      user: identity.kind === "telegram" ? identity.profile : null,
      identity: {
        provider: subject.provider,
        pubkey,
        subject: subject.subject,
        label: labelOf(identity),
      },
      nostrPublicKey: pubkey,
      signer: { pubkey: opts.signerPubkey ?? opts.signer.signerPubkey ?? "" },
      policy,
    };
  }
  if (!opts.custody)
    throw new Error("NOSTR_DERIVATION_SECRET / key custody is not configured");
  // No previous generations (the usual case) → one derivation, no plan.
  const rotating =
    "previous" in opts.custody &&
    (opts.custody as RotatingCustody).previous.length > 0;
  const [key, plan] = await Promise.all([
    opts.custody.deriveKey(subject),
    rotating ? planKeyRotation(opts.custody, subject) : null,
  ]);
  return {
    user: identity.kind === "telegram" ? identity.profile : null,
    identity: {
      provider: subject.provider,
      pubkey: key.publicKey,
      subject: subject.subject,
      label: labelOf(identity),
    },
    nostrPublicKey: key.publicKey,
    nostrPrivateKey: key.privateKey,
    ...(plan?.previous.length
      ? { rotation: { keyId: plan.current.keyId, previous: plan.previous } }
      : {}),
    policy,
  };
}
