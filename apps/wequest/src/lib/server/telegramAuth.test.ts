// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import { SignJWT } from "jose";
import { mintSession } from "@holons/auth-server";
import {
  buildWequestAuth,
  readTelegramSession,
  verifySession,
} from "./telegramAuth";

const JWT_SECRET = "a".repeat(48);
const auth = buildWequestAuth({ AUTH_JWT_SECRET: JWT_SECRET });

describe("wequest sessions", () => {
  it("round-trips a Telegram profile and carries the claims for renewal", async () => {
    const profile = { id: "42", first_name: "Ann", username: "ann" };
    const { token } = await mintSession(
      { kind: "telegram", profile },
      auth.session,
    );
    const session = await readTelegramSession(token, auth);
    expect(session?.profile).toMatchObject(profile);
    expect(session?.claims.sub).toBe("telegram:42");
    expect(session?.claims.jti).toBeTruthy();
  });

  // Everyone signed in before wequest moved to the shared session code holds
  // a token like this one: no jti, no subject version, no auth_time.
  it("still accepts the sessions people already hold", async () => {
    const legacy = await new SignJWT({ id: "42", first_name: "Ann" })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer("holons-wequest")
      .setAudience("holons-wequest")
      .setSubject("telegram:42")
      .setIssuedAt()
      .setExpirationTime("30d")
      .sign(new TextEncoder().encode(JWT_SECRET));
    expect(await verifySession(legacy, auth)).toMatchObject({
      id: "42",
      first_name: "Ann",
    });
  });

  it("accepts only wequest sessions, though the apps share the JWT secret", async () => {
    const tg = { kind: "telegram" as const, profile: { id: "42" } };
    for (const realm of [
      { issuer: "holons-kiosk", audience: "holons-kiosk" },
      { issuer: "holons", audience: "holons-web" },
    ]) {
      const { token } = await mintSession(tg, { ...auth.session, ...realm });
      expect(await verifySession(token, auth)).toBeNull();
    }
    // A key session carries no Telegram profile.
    const { token } = await mintSession(
      { kind: "key", pubkey: "ab".repeat(32), provider: "nostr" },
      auth.session,
    );
    expect(await verifySession(token, auth)).toBeNull();
  });

  it("keeps the community session policy beside a Business dashboard's env", () => {
    const beside = buildWequestAuth({
      AUTH_JWT_SECRET: JWT_SECRET,
      HOLONS_EDITION: "org",
    });
    expect(beside.session.policy).toEqual(auth.session.policy);
  });
});
