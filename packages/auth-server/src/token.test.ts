// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import {
  COMMUNITY_SESSION_POLICY,
  createMemoryRevocationStore,
} from "@holons/core/auth";
import { challengeOf, parseAppClients, sealAppCode } from "./clients.js";
import {
  mintSession,
  readSession,
  revokeSession,
  type SessionContext,
  type SessionIdentity,
} from "./session.js";
import { fakeSigner } from "./test-signer.js";
import { exchangeAppCode, type TokenDeps } from "./token.js";

const SECRET = "test-jwt-secret-of-some-length-0123456789";
const CLIENT = "e".repeat(64);
const MINE = "ab".repeat(32);
const WEB = { client_id: "kronos", redirect_uri: "https://kronos.example.org/" };
const NOTES = { client_id: "notes", redirect_uri: "https://notes.example/cb" };

const clients = parseAppClients(
  JSON.stringify({
    kronos: {
      name: "KronOS",
      redirects: ["https://kronos.example.org/"],
      custody: "device",
      firstParty: true,
    },
    kairos: {
      name: "KairOS",
      redirects: ["https://kairos.example.org/"],
      custody: "device",
      firstParty: true,
    },
    notes: { name: "Notes", redirects: ["https://notes.example/cb"] },
  }),
);

const ann: SessionIdentity = {
  kind: "custodial",
  provider: "email",
  subject: "ann@example.org",
  profile: { email: "ann@example.org", name: "Ann" },
};

function world(opts: { allowRelease?: boolean } = {}) {
  const store = createMemoryRevocationStore();
  const session: SessionContext = {
    issuer: "holons-id",
    audience: "holons-id",
    jwtSecret: SECRET,
    policy: COMMUNITY_SESSION_POLICY,
    store,
  };
  const fake = fakeSigner(opts);
  const deps: TokenDeps = {
    clients,
    jwtSecret: SECRET,
    session,
    store,
    signer: fake.signer,
  };
  /** What the browser brings back to the app after signing in. */
  async function trip(
    who: SessionIdentity = ann,
    app: { client_id: string; redirect_uri: string } = WEB,
  ) {
    const verifier = randomBytes(32).toString("base64url");
    const { token } = await mintSession(who, session);
    const code = await sealAppCode(
      {
        token,
        app: app.client_id,
        redirect: app.redirect_uri,
        challenge: challengeOf(verifier),
      },
      SECRET,
    );
    return {
      token,
      body: { ...app, code, code_verifier: verifier, client_pubkey: CLIENT },
    };
  }
  return { ...fake, deps, session, store, trip };
}

describe("POST /token", () => {
  it("gives one of our own apps the account's key, sealed to its client key", async () => {
    const w = world();
    const { body } = await w.trip();
    const res = await exchangeAppCode(body, w.deps);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      custody: "device",
      created: true,
      profile: { name: "Ann", email: "ann@example.org" },
    });
    const pubkey = res.body.pubkey as string;
    expect(res.body.did).toBe(`did:nostr:${pubkey}`);
    expect(res.body.sealed_key).toBe(`sealed(${pubkey})→${CLIENT}`);
    expect(res.body).not.toHaveProperty("bunker");
    // The next sign-in, on another device or app, is the same person.
    const again = await exchangeAppCode(
      (await w.trip(ann, { client_id: "kairos", redirect_uri: "https://kairos.example.org/" })).body,
      w.deps,
    );
    expect(again.body).toMatchObject({ pubkey, created: false });
  });

  it("gives any other app a signer connection, never the key, and nothing about the person", async () => {
    const w = world();
    const res = await exchangeAppCode((await w.trip(ann, NOTES)).body, w.deps);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ custody: "signer" });
    expect(String(res.body.bunker)).toMatch(/^bunker:\/\//);
    expect(res.body).not.toHaveProperty("sealed_key");
    expect(res.body).not.toHaveProperty("profile");
    expect(w.calls.some((c) => c.startsWith("release"))).toBe(false);
  });

  it("opens a code once", async () => {
    const w = world();
    const { body } = await w.trip();
    expect((await exchangeAppCode(body, w.deps)).status).toBe(200);
    expect(await exchangeAppCode(body, w.deps)).toEqual({
      status: 400,
      body: { error: "invalid_grant" },
    });
  });

  it("refuses the wrong verifier, redirect or app — and an unknown app before anything else", async () => {
    const w = world();
    const { body } = await w.trip();
    const bad = (over: Record<string, unknown>) =>
      exchangeAppCode({ ...body, ...over }, w.deps);
    expect(
      (await bad({ code_verifier: randomBytes(32).toString("base64url") })).body,
    ).toEqual({ error: "invalid_grant" });
    expect(
      (await bad({ client_id: "kairos", redirect_uri: "https://kairos.example.org/" })).body,
    ).toEqual({ error: "invalid_grant" });
    expect((await bad({ redirect_uri: "https://evil.example/" })).body).toEqual({
      error: "invalid_client",
    });
    expect((await bad({ client_id: "nope" })).body).toEqual({
      error: "invalid_client",
    });
    expect((await bad({ client_pubkey: "not-a-key" })).body).toEqual({
      error: "invalid_request",
    });
    expect((await bad({ code: "junk" })).body).toEqual({ error: "invalid_grant" });
    // None of those made an account or spent the real code.
    expect(w.accounts.size).toBe(0);
    expect((await exchangeAppCode(body, w.deps)).status).toBe(200);
  });

  it("refuses a code whose sign-in was signed out meanwhile", async () => {
    const w = world();
    const { body, token } = await w.trip();
    await revokeSession((await readSession(token, w.session))!, w.session);
    expect((await exchangeAppCode(body, w.deps)).body).toEqual({
      error: "invalid_grant",
    });
    expect(w.accounts.size).toBe(0);
  });

  it("a sign-in whose address is only claimed opens nothing", async () => {
    const w = world();
    const ms: SessionIdentity = {
      kind: "custodial",
      provider: "oidc",
      subject: "https://login.microsoftonline.com/t/v2.0|oid-9",
      profile: { email: "ceo@victim.org" },
    };
    await exchangeAppCode((await w.trip({ ...ann, subject: "ceo@victim.org" })).body, w.deps);
    const res = await exchangeAppCode((await w.trip(ms)).body, w.deps);
    expect(res).toEqual({ status: 400, body: { error: "invalid_grant" } });
    expect(w.accounts.size).toBe(1);
  });

  it("refuses a suspended account", async () => {
    const w = world();
    await exchangeAppCode((await w.trip()).body, w.deps);
    for (const a of w.accounts.values()) a.status = "suspended";
    expect(await exchangeAppCode((await w.trip()).body, w.deps)).toEqual({
      status: 403,
      body: { error: "access_denied" },
    });
  });

  it("answers plainly when the vault will not release keys", async () => {
    const w = world({ allowRelease: false });
    expect(await exchangeAppCode((await w.trip()).body, w.deps)).toEqual({
      status: 503,
      body: { error: "temporarily_unavailable" },
    });
  });

  it("is off without a signer", async () => {
    const w = world();
    expect(
      await exchangeAppCode((await w.trip()).body, { ...w.deps, signer: null }),
    ).toEqual({ status: 503, body: { error: "temporarily_unavailable" } });
  });
});

describe("POST /token with a key the person already has", () => {
  const key = { pubkey: MINE, sealed: "good" };

  it("a new account takes it", async () => {
    const w = world();
    const res = await exchangeAppCode({ ...(await w.trip()).body, key }, w.deps);
    expect(res.body).toMatchObject({ pubkey: MINE, created: true });
  });

  it("an address that already has an identity keeps it, and the app is told whose", async () => {
    const w = world();
    const first = await exchangeAppCode((await w.trip()).body, w.deps);
    const res = await exchangeAppCode({ ...(await w.trip()).body, key }, w.deps);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: "account_exists",
      pubkey: first.body.pubkey,
      did: first.body.did,
    });
  });

  it("is refused from an app that does not hold keys, and when malformed or not sealed by its holder", async () => {
    const w = world();
    expect(
      (await exchangeAppCode({ ...(await w.trip(ann, NOTES)).body, key }, w.deps)).body,
    ).toEqual({ error: "invalid_request" });
    expect(
      (await exchangeAppCode({ ...(await w.trip()).body, key: { pubkey: "x" } }, w.deps)).body,
    ).toEqual({ error: "invalid_request" });
    expect(
      (
        await exchangeAppCode(
          { ...(await w.trip()).body, key: { pubkey: MINE, sealed: "garbage" } },
          w.deps,
        )
      ).body,
    ).toEqual({ error: "invalid_key" });
    expect(w.accounts.size).toBe(0);
  });

  it("a key that is someone else's account is refused", async () => {
    const w = world();
    await exchangeAppCode({ ...(await w.trip()).body, key }, w.deps);
    const bob = { ...ann, subject: "bob@example.org" };
    expect(
      await exchangeAppCode({ ...(await w.trip(bob)).body, key }, w.deps),
    ).toEqual({ status: 409, body: { error: "key_taken" } });
  });
});
