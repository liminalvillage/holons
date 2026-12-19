// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import { SignJWT } from "jose";
import {
  BUSINESS_SESSION_POLICY,
  COMMUNITY_SESSION_POLICY,
  createMemoryRevocationStore,
} from "@holons/core/auth";
import {
  mintSession,
  readSession,
  revokeAllSessions,
  revokeSession,
  sessionCookieOptions,
  sessionSubject,
  verifySessionIdentity,
  type SessionContext,
  type SessionIdentity,
} from "./session.js";

const JWT_SECRET = "a".repeat(48);
const T0 = 1_800_000_000;

function ctx(over: Partial<SessionContext> = {}): SessionContext & {
  at: (t: number) => SessionContext;
} {
  const base: SessionContext = {
    issuer: "holons",
    audience: "holons-web",
    jwtSecret: JWT_SECRET,
    policy: COMMUNITY_SESSION_POLICY,
    store: createMemoryRevocationStore(),
    now: () => T0,
    ...over,
  };
  return { ...base, at: (t: number) => ({ ...base, now: () => t }) };
}

const tg: SessionIdentity = {
  kind: "telegram",
  profile: { id: "42", first_name: "Ann", username: "ann" },
};
const email: SessionIdentity = {
  kind: "custodial",
  provider: "email",
  subject: "ann@acme.coop",
  profile: { email: "ann@acme.coop" },
};
const oidc: SessionIdentity = {
  kind: "custodial",
  provider: "oidc",
  subject: "https://accounts.google.com|1234",
  providerId: "google",
  profile: { name: "Ann", email: "ann@acme.coop" },
};
const key: SessionIdentity = {
  kind: "key",
  pubkey: "ab".repeat(32),
  provider: "passkey",
};

describe("session round-trip", () => {
  it.each([tg, email, oidc, key])("restores $kind identities", async (id) => {
    const c = ctx();
    const { token } = await mintSession(id, c);
    const read = await readSession(token, c);
    expect(read?.identity).toEqual(id);
    expect(read?.claims.sub).toBe(sessionSubject(id));
    expect(read?.claims.jti).toBeTruthy();
  });

  it("carries the address an OIDC sign-in proved, apart from the one its provider reports", async () => {
    const c = ctx();
    const proved: SessionIdentity = {
      ...oidc,
      vouchedEmail: " Ann@Example.org ",
    } as SessionIdentity;
    const read = await readSession((await mintSession(proved, c)).token, c);
    expect(read?.identity).toMatchObject({
      vouchedEmail: "ann@example.org",
      profile: { email: "ann@acme.coop" },
    });
    // Not an address: dropped, never passed on as proof.
    const junk = { ...oidc, vouchedEmail: "not an address" } as SessionIdentity;
    const readJunk = await readSession((await mintSession(junk, c)).token, c);
    expect(readJunk?.identity).not.toHaveProperty("vouchedEmail");
  });

  it("uses distinct subjects per provider", () => {
    expect(sessionSubject(tg)).toBe("telegram:42");
    expect(sessionSubject(email)).toBe("email:ann@acme.coop");
    expect(sessionSubject(oidc)).toBe("oidc:https://accounts.google.com|1234");
    expect(sessionSubject(key)).toBe(`nostr:${"ab".repeat(32)}`);
  });

  it("rejects a different secret and garbage", async () => {
    const c = ctx();
    const { token } = await mintSession(tg, c);
    expect(
      await readSession(token, { ...c, jwtSecret: "b".repeat(48) }),
    ).toBeNull();
    expect(await readSession("not.a.jwt", c)).toBeNull();
    expect(await verifySessionIdentity(undefined, c)).toBeNull();
  });

  it("refuses to mint a malformed key session or without a secret", async () => {
    await expect(
      mintSession({ kind: "key", pubkey: "nope", provider: "nostr" }, ctx()),
    ).rejects.toThrow();
    await expect(mintSession(tg, ctx({ jwtSecret: "" }))).rejects.toThrow();
  });

  it("still accepts a session minted before revocation claims existed", async () => {
    const c = ctx();
    const legacy = await new SignJWT({ id: "42", first_name: "Ann" })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer("holons")
      .setAudience("holons-web")
      .setSubject("telegram:42")
      .setIssuedAt(T0 - 60)
      .setExpirationTime(T0 + 3600)
      .sign(new TextEncoder().encode(JWT_SECRET));
    const read = await readSession(legacy, c);
    expect(read?.identity).toEqual({
      kind: "telegram",
      profile: { id: "42", first_name: "Ann" },
    });
  });
});

describe("lifetimes", () => {
  it("community: 30-day sliding window, cookie maxAge matches", async () => {
    const c = ctx();
    const { token, expiresAt } = await mintSession(tg, c);
    expect(expiresAt).toBe(T0 + COMMUNITY_SESSION_POLICY.idleTtlS);
    expect(sessionCookieOptions(true, expiresAt, { now: T0 }).maxAge).toBe(
      COMMUNITY_SESSION_POLICY.idleTtlS,
    );
    expect(await readSession(token, c.at(expiresAt + 1))).toBeNull();
  });

  it("business: renewals slide but never past the absolute cap", async () => {
    const c = ctx({ policy: BUSINESS_SESSION_POLICY });
    const first = await mintSession(email, c);
    expect(first.expiresAt).toBe(T0 + BUSINESS_SESSION_POLICY.idleTtlS);

    // Renew near the end of the absolute window: expiry is clamped to it.
    const late = T0 + BUSINESS_SESSION_POLICY.absoluteTtlS - 3600;
    const prev = await readSession(first.token, c.at(T0 + 60));
    const renewed = await mintSession(email, c.at(late), prev!.claims);
    expect(renewed.expiresAt).toBe(T0 + BUSINESS_SESSION_POLICY.absoluteTtlS);
    expect(
      await readSession(
        renewed.token,
        c.at(T0 + BUSINESS_SESSION_POLICY.absoluteTtlS + 1),
      ),
    ).toBeNull();
  });
});

describe("revocation", () => {
  it("logout denylists only this token", async () => {
    const c = ctx();
    const a = await mintSession(tg, c);
    const b = await mintSession(tg, c);
    const session = await readSession(a.token, c);
    await revokeSession(session!, c);
    expect(await readSession(a.token, c)).toBeNull();
    expect(await readSession(b.token, c)).not.toBeNull();
  });

  it("logout everywhere kills every token of that subject only", async () => {
    const c = ctx();
    const a = await mintSession(oidc, c);
    const b = await mintSession(oidc, c);
    const other = await mintSession(email, c);
    await revokeAllSessions(oidc, c);
    expect(await readSession(a.token, c)).toBeNull();
    expect(await readSession(b.token, c)).toBeNull();
    expect(await readSession(other.token, c)).not.toBeNull();
    // A fresh sign-in afterwards works again.
    const fresh = await mintSession(oidc, c);
    expect(await readSession(fresh.token, c)).not.toBeNull();
  });
});
