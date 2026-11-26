// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Session → what the client receives: the identity, and for custodial
// sign-ins (Telegram, email, OIDC) the per-user signing key derived by the
// server's KeyCustody. Key-based sessions get no key (the browser holds it).

import {
  planKeyRotation,
  type AuthIdentity,
  type CustodialSubject,
  type KeyCustody,
  type KeyRotationPlan,
} from "@holons/core/auth";
import type { SessionIdentity, TelegramProfile } from "./session";

export interface SessionResponse {
  /** Telegram profile (Telegram sessions only — the client treats it as such). */
  user: TelegramProfile | null;
  identity: AuthIdentity;
  nostrPublicKey?: string;
  nostrPrivateKey?: string;
  /** Public keys earlier custody generations gave this subject (rotation). */
  rotation?: { keyId: string; previous: KeyRotationPlan["previous"] };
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
  if (!opts.custody)
    throw new Error("NOSTR_DERIVATION_SECRET / key custody is not configured");
  const subject = custodialSubjectOf(identity)!;
  const key = await opts.custody.deriveKey(subject);
  const plan = await planKeyRotation(opts.custody, subject);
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
    ...(plan.previous.length
      ? { rotation: { keyId: plan.current.keyId, previous: plan.previous } }
      : {}),
    policy,
  };
}
