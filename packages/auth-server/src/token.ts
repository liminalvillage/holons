// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Holons ID: POST /token — an app redeems the code it was sent back with
// (./clients.ts has the whole trip). This is where a sign-in becomes an
// ACCOUNT and the app gets what it needs to act as it:
//
//   device custody   the account's key, sealed to the app's client key
//   signer custody   a NIP-46 connection for the client key
//
// The account is entered here and nowhere earlier, on purpose. A person who
// already has a key may bring it (`key`, sealed to the vault): that must be
// said by the app that STARTED the trip — the one holding the PKCE verifier —
// and never by the link the browser followed. Were a key accepted at
// /authorize, a forged link could give a newcomer's account a key its author
// knows.

import {
  didOf,
} from "@holons/core/identity";
import {
  sessionAuthTime,
  type AdoptedKey,
  type SessionRevocationStore,
  type SignerControlClient,
} from "@holons/core/auth";
import { enterAccount, JOIN_PROOF_S, provenOfSession } from "./accounts.js";
import { appRedirect, openAppCode, type AppClient } from "./clients.js";
import { readSession, type SessionContext } from "./session.js";

const HEX64 = /^[0-9a-f]{64}$/;

/** The body of POST /token (OAuth's names, plus the client key). */
export interface TokenRequest {
  client_id?: unknown;
  redirect_uri?: unknown;
  code?: unknown;
  code_verifier?: unknown;
  /** The key the app made for this device or connection (64 hex). */
  client_pubkey?: unknown;
  /** A key the person already has, sealed to the vault (`sealAdoptedKey`). */
  key?: unknown;
}

export interface TokenDeps {
  clients: Map<string, AppClient>;
  jwtSecret: string;
  session: SessionContext;
  store: SessionRevocationStore;
  signer: Pick<
    SignerControlClient,
    | "resolveSignIn"
    | "openAccount"
    | "linkSignIn"
    | "unlinkSignIn"
    | "signIns"
    | "release"
    | "authorize"
  > | null;
  now?: number;
}

export interface TokenResponse {
  status: number;
  body: Record<string, unknown>;
}

const refuse = (
  status: number,
  error: string,
  more: Record<string, unknown> = {},
): TokenResponse => ({ status, body: { error, ...more } });

function adoptedKey(raw: unknown): AdoptedKey | null {
  if (!raw || typeof raw !== "object") return null;
  const k = raw as { pubkey?: unknown; sealed?: unknown };
  const pubkey = String(k.pubkey ?? "").toLowerCase();
  if (!HEX64.test(pubkey)) return null;
  if (typeof k.sealed !== "string" || !k.sealed || k.sealed.length > 2048)
    return null;
  return { pubkey, sealed: k.sealed };
}

/**
 * Redeem an app code. Every refusal is an OAuth error code; none says more
 * than the app needs to tell the person what to do next.
 */
export async function exchangeAppCode(
  req: TokenRequest,
  deps: TokenDeps,
): Promise<TokenResponse> {
  if (!deps.signer || !deps.jwtSecret)
    return refuse(503, "temporarily_unavailable");
  const found = appRedirect(deps.clients, req.client_id, req.redirect_uri);
  if (!found) return refuse(400, "invalid_client");
  const { app, redirect } = found;
  const clientPubkey = String(req.client_pubkey ?? "").toLowerCase();
  if (!HEX64.test(clientPubkey)) return refuse(400, "invalid_request");
  let key: AdoptedKey | undefined;
  if (req.key !== undefined && req.key !== null) {
    // Only an app that holds the key afterwards may bring one.
    if (app.custody !== "device") return refuse(400, "invalid_request");
    const k = adoptedKey(req.key);
    if (!k) return refuse(400, "invalid_request");
    key = k;
  }

  const opened = await openAppCode(
    req.code,
    { app: app.id, redirect, verifier: req.code_verifier },
    deps.jwtSecret,
    deps.now,
  );
  if (!opened) return refuse(400, "invalid_grant");
  // Once: a code seen in a log or a history opens nothing.
  if (!(await deps.store.consume(opened.id, opened.expiresAt)))
    return refuse(400, "invalid_grant");
  // The sign-in it was made in must still stand (not signed out since).
  const session = await readSession(opened.token, deps.session);
  const proven = session ? provenOfSession(session.identity) : null;
  if (!session || !proven) return refuse(400, "invalid_grant");

  const now = deps.now ?? Math.floor(Date.now() / 1000);
  const entered = await enterAccount(deps.signer, proven, {
    key,
    fresh: now - sessionAuthTime(session.claims, now) <= JOIN_PROOF_S,
  });
  if (!entered.ok) {
    switch (entered.reason) {
      case "suspended":
        return refuse(403, "access_denied");
      case "exists":
        // The sign-in has an identity already, and it is not the key brought.
        return refuse(409, "account_exists", {
          pubkey: entered.pubkey,
          ...(entered.pubkey ? { did: didOf(entered.pubkey) } : {}),
        });
      case "key-taken":
        return refuse(409, "key_taken");
      case "bad-key":
        return refuse(400, "invalid_key");
      case "needs-email":
        return refuse(400, "invalid_grant");
    }
  }

  const base = {
    pubkey: entered.pubkey,
    did: didOf(entered.pubkey),
    created: entered.created,
  };
  try {
    if (app.custody === "device") {
      const released = await deps.signer.release({
        subject: entered.account,
        clientPubkey,
      });
      if (released.pubkey !== entered.pubkey)
        return refuse(500, "server_error");
      const id = session.identity;
      const profile =
        id.kind === "custodial"
          ? {
              name: id.profile.name,
              // The address they proved, never one a provider only reports.
              email: id.provider === "email" ? id.subject : id.vouchedEmail,
              picture: id.profile.picture,
            }
          : id.kind === "telegram"
            ? {
                name:
                  [id.profile.first_name, id.profile.last_name]
                    .filter(Boolean)
                    .join(" ") || id.profile.username,
                picture: id.profile.photo_url,
              }
            : {};
      return {
        status: 200,
        body: { ...base, custody: "device", sealed_key: released.sealed, profile },
      };
    }
    const grant = await deps.signer.authorize({
      subject: entered.account,
      clientPubkey,
      role: "member",
      sessionId: session.claims.jti,
    });
    if (grant.pubkey !== entered.pubkey) return refuse(500, "server_error");
    return {
      status: 200,
      body: {
        ...base,
        custody: "signer",
        bunker: grant.bunker,
        expires_at: grant.expiresAt,
      },
    };
  } catch (err) {
    console.error("[id] token: signer refused:", (err as Error)?.message);
    return refuse(503, "temporarily_unavailable");
  }
}
