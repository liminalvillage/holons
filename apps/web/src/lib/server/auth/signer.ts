// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Signer custody (org edition): the web server's side of the NIP-46 flow.
// After a verified email/OIDC (or Telegram) sign-in, the browser sends the
// pubkey of a client key it generated for this session; we ask the tenant
// signer to authorize exactly that key for exactly this subject, until the
// session's absolute end. Logout revokes it; logout-everywhere revokes every
// client of the subject. The user's secret key never passes through here.

import {
  signerSubjectId,
  type SessionClaims,
  type SessionPolicy,
  type SignerAuthorizeResponse,
  type SignerControlClient,
} from "@holons/core/auth";
import { custodialSubjectOf } from "@holons/auth-server";
import type { SessionIdentity } from "./session";

const HEX64 = /^[0-9a-f]{64}$/;

/** The signer subject id of a session, or null for key-based sessions. */
export function signerSubjectOf(identity: SessionIdentity): string | null {
  const s = custodialSubjectOf(identity);
  return s ? signerSubjectId(s) : null;
}

/** When a client grant should end: the session's absolute end, if the policy has one. */
export function grantExpiry(
  policy: SessionPolicy,
  claims: SessionClaims | undefined,
  now = Math.floor(Date.now() / 1000),
): number | undefined {
  if (!policy.absoluteTtlS) return undefined; // the signer applies its own cap
  return (claims?.auth_time ?? now) + policy.absoluteTtlS;
}

/** Authorize the browser's session client key. Throws on a bad key or a key-based session. */
export async function authorizeSessionClient(
  signer: SignerControlClient,
  identity: SessionIdentity,
  clientPubkey: unknown,
  opts: { policy: SessionPolicy; claims?: SessionClaims },
): Promise<SignerAuthorizeResponse> {
  const subject = signerSubjectOf(identity);
  if (!subject)
    throw new Error(
      "This session holds its own key; there is nothing to authorize.",
    );
  const client = String(clientPubkey ?? "").toLowerCase();
  if (!HEX64.test(client))
    throw new Error("clientPubkey must be a 64-hex pubkey");
  return signer.authorize({
    subject,
    clientPubkey: client,
    role: "member",
    expiresAt: grantExpiry(opts.policy, opts.claims),
    sessionId: opts.claims?.jti,
  });
}

/**
 * Whether `authorizeSessionClient` failed because the request was refused (a
 * 400 the person may read) rather than because the signer could not be
 * reached. Told by the message: the signer's errors carry no code.
 */
export function isSignerRefusal(message: string): boolean {
  return /clientPubkey|own key|suspended|another subject/.test(message);
}

/**
 * Logout: revoke this session's client (when the browser names it) or, for
 * logout-everywhere, every client of the subject. Best effort — the session
 * cookie is revoked regardless; an unreachable signer is logged.
 */
export async function revokeSessionClients(
  signer: SignerControlClient | null,
  identity: SessionIdentity,
  opts: { everywhere: boolean; clientPubkey?: string | null },
): Promise<number> {
  const subject = signerSubjectOf(identity);
  if (!signer || !subject) return 0;
  try {
    if (opts.everywhere)
      return (await signer.revoke({ subject, all: true })).revoked;
    const client = String(opts.clientPubkey ?? "").toLowerCase();
    if (!HEX64.test(client)) return 0;
    return (await signer.revoke({ subject, clientPubkey: client })).revoked;
  } catch (err) {
    console.error("[auth] signer revoke failed:", (err as Error)?.message);
    return 0;
  }
}
