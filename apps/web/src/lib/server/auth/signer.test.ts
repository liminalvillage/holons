// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import {
  BUSINESS_SESSION_POLICY,
  COMMUNITY_SESSION_POLICY,
  type SignerControlClient,
} from "@holons/core/auth";
import { buildSessionResponse } from "@holons/auth-server";
import {
  authorizeSessionClient,
  grantExpiry,
  revokeSessionClients,
  signerSubjectOf,
} from "./signer";
import type { SessionIdentity } from "./session";

const BUNKER = "c".repeat(64);
const USER = "d".repeat(64);
const CLIENT = "e".repeat(64);

function fakeSigner() {
  const calls: { op: string; arg: unknown }[] = [];
  const signer: SignerControlClient = {
    signerPubkey: BUNKER,
    authorize: async (req) => {
      calls.push({ op: "authorize", arg: req });
      return {
        pubkey: USER,
        bunker: `bunker://${BUNKER}?relay=wss%3A%2F%2Fr&secret=s`,
        expiresAt: 9,
      };
    },
    revoke: async (req) => {
      calls.push({ op: "revoke", arg: req });
      return { revoked: 1 };
    },
    ensure: async (subject) => {
      calls.push({ op: "ensure", arg: subject });
      return { pubkey: USER, created: false };
    },
    suspend: async () => ({ ok: true, revoked: 0 }),
    suspendPubkey: async () => ({ ok: true, revoked: 0 }),
    resume: async () => ({ ok: true, revoked: 0 }),
    rotate: async () => {
      throw new Error("unused");
    },
    // Holons ID accounts: a tenant server has none.
    resolveSignIn: async () => null,
    accountOfKey: async () => null,
    openAccount: async () => {
      throw new Error("unused");
    },
    linkSignIn: async () => {
      throw new Error("unused");
    },
    unlinkSignIn: async () => {
      throw new Error("unused");
    },
    signIns: async () => [],
    release: async () => {
      throw new Error("unused");
    },
  };
  return { signer, calls };
}

const email: SessionIdentity = {
  kind: "custodial",
  provider: "email",
  subject: "ann@acme.coop",
  profile: { email: "ann@acme.coop" },
};
const keyed: SessionIdentity = {
  kind: "key",
  pubkey: "ab".repeat(32),
  provider: "nostr",
};

describe("signer custody (org edition)", () => {
  it("the session response carries the pubkey and the bunker, never a key", async () => {
    const { signer, calls } = fakeSigner();
    const res = await buildSessionResponse(email, {
      custody: null,
      signer,
      signerPubkey: BUNKER,
      policy: { allowKeyExport: false, custodialOnly: true },
    });
    expect(res.nostrPrivateKey).toBeUndefined();
    expect(res.nostrPublicKey).toBe(USER);
    expect(res.identity).toMatchObject({
      provider: "email",
      pubkey: USER,
      subject: "ann@acme.coop",
    });
    expect(res.signer).toEqual({ pubkey: BUNKER });
    expect(JSON.stringify(res)).not.toMatch(/privateKey|nsec/);
    expect(calls).toEqual([{ op: "ensure", arg: "email:ann@acme.coop" }]);
  });

  it("authorizes the browser's client key for the session subject until the session's absolute end", async () => {
    const { signer, calls } = fakeSigner();
    const res = await authorizeSessionClient(
      signer,
      email,
      CLIENT.toUpperCase(),
      {
        policy: BUSINESS_SESSION_POLICY,
        claims: { auth_time: 1000, jti: "j1" },
      },
    );
    expect(res.pubkey).toBe(USER);
    expect(calls[0]).toEqual({
      op: "authorize",
      arg: {
        subject: "email:ann@acme.coop",
        clientPubkey: CLIENT,
        role: "member",
        expiresAt: 1000 + BUSINESS_SESSION_POLICY.absoluteTtlS,
        sessionId: "j1",
      },
    });
    await expect(
      authorizeSessionClient(signer, email, "nope", {
        policy: BUSINESS_SESSION_POLICY,
      }),
    ).rejects.toThrow(/clientPubkey/);
    await expect(
      authorizeSessionClient(signer, keyed, CLIENT, {
        policy: BUSINESS_SESSION_POLICY,
      }),
    ).rejects.toThrow(/own key/);
    expect(
      grantExpiry(COMMUNITY_SESSION_POLICY, { auth_time: 5 }),
    ).toBeUndefined();
  });

  it("logout revokes this client; logout-everywhere revokes every client", async () => {
    const { signer, calls } = fakeSigner();
    expect(
      await revokeSessionClients(signer, email, {
        everywhere: false,
        clientPubkey: CLIENT,
      }),
    ).toBe(1);
    expect(
      await revokeSessionClients(signer, email, { everywhere: true }),
    ).toBe(1);
    expect(
      await revokeSessionClients(signer, email, {
        everywhere: false,
        clientPubkey: "junk",
      }),
    ).toBe(0);
    expect(
      await revokeSessionClients(signer, keyed, { everywhere: true }),
    ).toBe(0);
    expect(await revokeSessionClients(null, email, { everywhere: true })).toBe(
      0,
    );
    expect(calls).toEqual([
      {
        op: "revoke",
        arg: { subject: "email:ann@acme.coop", clientPubkey: CLIENT },
      },
      { op: "revoke", arg: { subject: "email:ann@acme.coop", all: true } },
    ]);
    expect(signerSubjectOf({ kind: "telegram", profile: { id: "42" } })).toBe(
      "telegram:42",
    );
  });
});
