// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import { SignJWT } from "jose";
import { mintSession } from "@holons/auth-server";
import {
  deriveShiftCoordinatorKey,
  deriveTelegramNostrKey,
} from "@holons/core/auth";
import {
  buildKioskAuth,
  custodyProblem,
  memberKeyFor,
  readKioskSession,
  verifySession,
  verifySessionIdentity,
  returnDestination,
  verifyInitData,
  INIT_DATA_MAX_AGE_S,
} from "./telegramAuth";
import { createHmac } from "node:crypto";

const JWT_SECRET = "a".repeat(48);
const SECRET = "s3cret-derivation-secret";
const ENV = { AUTH_JWT_SECRET: JWT_SECRET, NOSTR_DERIVATION_SECRET: SECRET };
const auth = buildKioskAuth(ENV);

describe("member keys", () => {
  it("is the bot's key for the Telegram id, and null without a custody", async () => {
    const got = await memberKeyFor({ id: "235114395" }, auth);
    const legacy = deriveTelegramNostrKey("235114395", SECRET);
    expect(got).toEqual({
      nostrPublicKey: legacy.publicKey,
      nostrPrivateKey: legacy.privateKey,
    });
    const none = buildKioskAuth({ AUTH_JWT_SECRET: JWT_SECRET });
    expect(await memberKeyFor({ id: "235114395" }, none)).toBeNull();
    expect(custodyProblem(none)).toMatch(/not configured/);
  });

  it("signs as the same member and coordinator the secret gave", async () => {
    expect(await auth.identity.memberPubkey("42")).toBe(
      deriveTelegramNostrKey("42", SECRET).publicKey,
    );
    expect(await auth.identity.coordinatorPubkey()).toBe(
      deriveShiftCoordinatorKey(SECRET).publicKey,
    );
  });

  it("refuses KEY_CUSTODY=signer instead of deriving from the secret", async () => {
    const signer = buildKioskAuth({
      ...ENV,
      KEY_CUSTODY: "signer",
      SIGNER_URL: "https://signer.example",
      SIGNER_API_SECRET: "s".repeat(32),
      SIGNER_PUBKEY: "a".repeat(64),
    });
    expect(signer.custody).toBeNull();
    expect(await memberKeyFor({ id: "235114395" }, signer)).toBeNull();
    expect(await signer.identity.memberSigner("42")).toBeNull();
    expect(custodyProblem(signer)).toMatch(
      /KEY_CUSTODY=signer is not supported/,
    );
  });

  it("is the community edition even beside a Business dashboard's env", () => {
    const beside = buildKioskAuth({ ...ENV, HOLONS_EDITION: "org" });
    expect(beside.policy.keyCustody).toBe("derived");
    expect(beside.custody).not.toBeNull();
    expect(beside.session.policy).toEqual(auth.session.policy);
  });
});

describe("sessions", () => {
  const pubkey = "ab".repeat(32);
  const mint = async (identity: Parameters<typeof mintSession>[0]) =>
    (await mintSession(identity, auth.session)).token;

  it("round-trips a key identity and never surfaces it as a Telegram profile", async () => {
    const token = await mint({ kind: "key", pubkey, provider: "ethereum" });
    expect(await verifySessionIdentity(token, auth)).toEqual({
      kind: "key",
      pubkey,
      provider: "ethereum",
    });
    expect(await verifySession(token, auth)).toBeNull();
  });

  it("classifies a Telegram session as telegram", async () => {
    const token = await mint({
      kind: "telegram",
      profile: { id: "42", first_name: "Ann" },
    });
    const id = await verifySessionIdentity(token, auth);
    expect(id?.kind).toBe("telegram");
    expect(id?.kind === "telegram" && id.profile.id).toBe("42");
    expect((await verifySession(token, auth))?.id).toBe("42");
  });

  it("refuses to mint for a malformed pubkey", async () => {
    await expect(
      mint({ kind: "key", pubkey: "nope", provider: "nostr" }),
    ).rejects.toThrow();
  });

  it("rejects a tampered or foreign token", async () => {
    const token = await mint({ kind: "key", pubkey, provider: "nostr" });
    const other = buildKioskAuth({ ...ENV, AUTH_JWT_SECRET: "b".repeat(48) });
    expect(await verifySessionIdentity(token, other)).toBeNull();
    expect(await verifySessionIdentity("not.a.jwt", auth)).toBeNull();
  });

  // Everyone signed in before the kiosk moved to the shared session code
  // holds a token like this one: no jti, no subject version, no auth_time.
  const legacyToken = (sub: string, claims: Record<string, unknown>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer("holons-kiosk")
      .setAudience("holons-kiosk")
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime("30d")
      .sign(new TextEncoder().encode(JWT_SECRET));

  it("still accepts the sessions people already hold", async () => {
    const tg = await legacyToken("telegram:42", {
      id: "42",
      first_name: "Ann",
      username: "ann",
    });
    expect(await verifySession(tg, auth)).toMatchObject({
      id: "42",
      first_name: "Ann",
      username: "ann",
    });
    const key = await legacyToken(`nostr:${pubkey}`, { provider: "ethereum" });
    expect(await verifySessionIdentity(key, auth)).toEqual({
      kind: "key",
      pubkey,
      provider: "ethereum",
    });
  });

  it("accepts only kiosk sessions, though the web shares the JWT secret", async () => {
    const web = { ...auth.session, issuer: "holons", audience: "holons-web" };
    const tg = { kind: "telegram" as const, profile: { id: "42" } };
    const { token } = await mintSession(tg, web);
    expect(await readKioskSession(token, auth)).toBeNull();
    // An email/OIDC session is not something the kiosk knows how to serve.
    const custodial = await mint({
      kind: "custodial",
      provider: "email",
      subject: "a@b.co",
      profile: {},
    });
    expect(await readKioskSession(custodial, auth)).toBeNull();
  });
});

describe("returnDestination", () => {
  it("keeps the path and query of a hubs.network deep link", () => {
    expect(
      returnDestination("https://liminal.hubs.network/liminal/tasks?task=t1"),
    ).toBe("https://liminal.hubs.network/liminal/tasks?task=t1");
  });
  it("normalises a bare origin to its root", () => {
    expect(returnDestination("https://hubs.network")).toBe(
      "https://hubs.network/",
    );
  });
  it("allows localhost in dev", () => {
    expect(returnDestination("http://localhost:5173/x?event=e")).toBe(
      "http://localhost:5173/x?event=e",
    );
  });
  it("returns to a page on the callback's own origin, any domain", () => {
    const self = "https://app.holons.io";
    expect(returnDestination("https://app.holons.io/liminal?t=1", self)).toBe(
      "https://app.holons.io/liminal?t=1",
    );
    expect(returnDestination("https://app.holons.io/liminal")).toBe("/");
    expect(returnDestination("http://app.holons.io/", self)).toBe("/");
    expect(returnDestination("https://evil.example/", self)).toBe("/");
  });
  it("falls back to the root for a foreign origin, garbage, or nothing", () => {
    expect(returnDestination("https://evil.example/liminal")).toBe("/");
    expect(returnDestination("http://hubs.network/")).toBe("/");
    expect(returnDestination("not a url")).toBe("/");
    expect(returnDestination(undefined)).toBe("/");
  });
});

describe("verifyInitData", () => {
  const TOKEN = "123456:test-bot-token";
  const NOW = 1_800_000_000_000;

  /** initData exactly as Telegram signs it for a bot token. */
  function sign(fields: Record<string, string>, token = TOKEN): string {
    const check = Object.entries(fields)
      .map(([k, v]) => `${k}=${v}`)
      .sort()
      .join("\n");
    const secret = createHmac("sha256", "WebAppData").update(token).digest();
    const hash = createHmac("sha256", secret).update(check).digest("hex");
    return new URLSearchParams({ ...fields, hash }).toString();
  }
  const launch = (over: Record<string, string> = {}) => ({
    auth_date: String(NOW / 1000 - 60),
    user: JSON.stringify({
      id: 235114395,
      first_name: "Roberto",
      username: "rv",
    }),
    start_param: "-1001234567890",
    ...over,
  });

  it("returns the launching user and the start param", () => {
    expect(verifyInitData(sign(launch()), [TOKEN], NOW)).toEqual({
      profile: {
        id: "235114395",
        first_name: "Roberto",
        last_name: undefined,
        username: "rv",
        photo_url: undefined,
      },
      startParam: "-1001234567890",
    });
  });

  it("accepts whichever configured bot signed it", () => {
    const data = sign(launch(), "999:other-bot");
    expect(
      verifyInitData(data, [TOKEN, "999:other-bot"], NOW)?.profile.id,
    ).toBe("235114395");
    expect(verifyInitData(data, [TOKEN], NOW)).toBeNull();
  });

  it("rejects tampering, staleness and launches without a user", () => {
    const tampered = sign(launch()).replace("Roberto", "Mallory");
    expect(verifyInitData(tampered, [TOKEN], NOW)).toBeNull();
    const stale = launch({
      auth_date: String(NOW / 1000 - INIT_DATA_MAX_AGE_S - 1),
    });
    expect(verifyInitData(sign(stale), [TOKEN], NOW)).toBeNull();
    const { user: _user, ...anonymous } = launch();
    expect(verifyInitData(sign(anonymous), [TOKEN], NOW)).toBeNull();
    expect(verifyInitData("", [TOKEN], NOW)).toBeNull();
    expect(verifyInitData(sign(launch()), [], NOW)).toBeNull();
  });
});
