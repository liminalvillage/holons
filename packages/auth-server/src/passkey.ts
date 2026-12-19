// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Holons ID: a passkey as a sign-in of an account (the rule, and why two
// signatures, is @holons/core/auth passkey-signin.ts). Two calls, both made
// by the app itself with no cookie and no browser trip; the signatures are
// the whole proof.
//
//   link  {account, passkey}                 two signed events
//         → 200 {ok, already}                the passkey now opens the account
//   open  {proof, client_id, client_pubkey}  one signed event
//         → 200 {custody:"device", pubkey, did, sealed_key}
//         → 404 unknown_passkey              the passkey is its own identity
//
// Only our own apps that hold the key on the device may open: the answer is
// the account's key, sealed to the device key the request named.

import {
  didOf,
} from "@holons/core/identity";
import {
  NIP98_MAX_AGE_S,
  passkeySignIn,
  verifyPasskeyLink,
  verifyPasskeyOpen,
  type SessionRevocationStore,
  type SignerControlClient,
} from "@holons/core/auth";
import type { AppClient } from "./clients.js";

export interface PasskeyDeps {
  /** This call's own absolute URL: what the proofs were signed for. */
  url: string;
  signer: Pick<
    SignerControlClient,
    "resolveSignIn" | "accountOfKey" | "linkSignIn" | "release"
  > | null;
  /** Burns each proof so it counts once. */
  store: SessionRevocationStore;
  now?: number;
}

export interface PasskeyResponse {
  status: number;
  body: Record<string, unknown>;
}

const refuse = (status: number, error: string): PasskeyResponse => ({
  status,
  body: { error },
});

const HEX64 = /^[0-9a-f]{64}$/;

/** A proof counts once: remembered until it would be refused for its age anyway. */
async function once(deps: PasskeyDeps, id: string): Promise<boolean> {
  const now = deps.now ?? Math.floor(Date.now() / 1000);
  return deps.store.consume(`passkeyproof:${id}`, now + 2 * NIP98_MAX_AGE_S);
}

/** Add a passkey to the account whose key co-signed. */
export async function linkPasskey(
  input: { account?: unknown; passkey?: unknown },
  deps: PasskeyDeps,
): Promise<PasskeyResponse> {
  if (!deps.signer) return refuse(503, "temporarily_unavailable");
  const v = verifyPasskeyLink(
    { account: input?.account, passkey: input?.passkey },
    { url: deps.url },
    { now: deps.now },
  );
  if (!v.ok) return refuse(401, "invalid_proof");
  for (const id of v.ids)
    if (!(await once(deps, id))) return refuse(401, "invalid_proof");
  try {
    const account = await deps.signer.accountOfKey(v.accountPubkey);
    if (!account) return refuse(404, "unknown_account");
    if (account.status !== "active") return refuse(403, "access_denied");
    // A passkey whose key is itself an account's stays that account: linked
    // elsewhere, the same passkey would mean two people.
    if (await deps.signer.accountOfKey(v.passkeyPubkey))
      return refuse(409, "passkey_is_account");
    const signIn = passkeySignIn(v.passkeyPubkey);
    const have = await deps.signer.resolveSignIn(signIn);
    if (have)
      return have.account === account.account
        ? { status: 200, body: { ok: true, already: true } }
        : refuse(409, "passkey_taken");
    const linked = await deps.signer.linkSignIn(account.account, signIn);
    if (!linked.ok) return refuse(409, "passkey_taken");
    return { status: 200, body: { ok: true, already: false } };
  } catch (err) {
    console.error("[id] passkey link: signer refused:", (err as Error)?.message);
    return refuse(503, "temporarily_unavailable");
  }
}

/** Hand the account a passkey opens to the device that asked, sealed. */
export async function openWithPasskey(
  input: { proof?: unknown; client_id?: unknown; client_pubkey?: unknown },
  deps: PasskeyDeps & { clients: Map<string, AppClient> },
): Promise<PasskeyResponse> {
  if (!deps.signer) return refuse(503, "temporarily_unavailable");
  const clientId = String(input?.client_id ?? "");
  const app = deps.clients.get(clientId);
  // The key leaves only for our own apps that keep it on the device.
  if (!app || !app.firstParty || app.custody !== "device")
    return refuse(400, "invalid_client");
  const clientPubkey = String(input?.client_pubkey ?? "").toLowerCase();
  if (!HEX64.test(clientPubkey)) return refuse(400, "invalid_request");
  const v = verifyPasskeyOpen(
    input?.proof,
    { url: deps.url, clientId, clientPubkey },
    { now: deps.now },
  );
  if (!v.ok) return refuse(401, "invalid_proof");
  if (!(await once(deps, v.id))) return refuse(401, "invalid_proof");
  try {
    const account = await deps.signer.resolveSignIn(
      passkeySignIn(v.passkeyPubkey),
    );
    if (!account) return refuse(404, "unknown_passkey");
    if (account.status !== "active") return refuse(403, "access_denied");
    const released = await deps.signer.release({
      subject: account.account,
      clientPubkey,
    });
    if (released.pubkey !== account.pubkey) return refuse(500, "server_error");
    return {
      status: 200,
      body: {
        custody: "device",
        pubkey: account.pubkey,
        did: didOf(account.pubkey),
        sealed_key: released.sealed,
      },
    };
  } catch (err) {
    console.error("[id] passkey open: signer refused:", (err as Error)?.message);
    return refuse(503, "temporarily_unavailable");
  }
}
