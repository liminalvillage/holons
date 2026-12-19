// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import {
  createMemoryRevocationStore,
  deriveShiftCoordinatorKey,
  deriveTelegramNostrKey,
} from "@holons/core/auth";
import { buildAuthContext, custodyReady, publicConfigOf } from "./context.js";
import { mintSession, readSession } from "./session.js";

const SECRET = "derivation-secret-for-tests";
const kiosk = { issuer: "holons-kiosk", audience: "holons-kiosk" };
const web = { issuer: "holons", audience: "holons-web" };
const base = {
  AUTH_JWT_SECRET: "a".repeat(48),
  NOSTR_DERIVATION_SECRET: SECRET,
  TELEGRAM_OIDC_CLIENT_ID: " 123 ",
  TELEGRAM_OIDC_CLIENT_SECRET: "shh\n",
  TELEGRAM_OIDC_CALLBACK_ORIGIN: "https://hubs.network/",
};
const build = (env: Record<string, string | undefined>, realm = kiosk, extra = {}) =>
  buildAuthContext(env, { realm, store: createMemoryRevocationStore(), ...extra });

describe("buildAuthContext", () => {
  it("needs a session realm", () => {
    expect(() => buildAuthContext(base, {} as never)).toThrow(/realm/);
    expect(() =>
      buildAuthContext(base, { realm: { issuer: "x", audience: "" } }),
    ).toThrow(/realm/);
  });

  it("reads the Telegram client, trimmed, with the callback origin", () => {
    expect(build(base).telegram).toEqual({
      clientId: "123",
      clientSecret: "shh",
      callbackOrigin: "https://hubs.network",
    });
  });

  it("hands out the keys of the deployment's custody", async () => {
    const ctx = build(base);
    expect(custodyReady(ctx)).toBe(true);
    expect(await ctx.keys!.memberKey("235114395")).toEqual(
      deriveTelegramNostrKey("235114395", SECRET),
    );
    expect(await ctx.keys!.serviceKey("shift-coordinator")).toEqual(
      deriveShiftCoordinatorKey(SECRET),
    );
  });

  it("has no keys without a custody, and says so", () => {
    const ctx = build({ ...base, NOSTR_DERIVATION_SECRET: "" });
    expect(ctx.custody).toBeNull();
    expect(ctx.keys).toBeNull();
    expect(custodyReady(ctx)).toBe(false);
    expect(publicConfigOf(ctx).methods).not.toContain("telegram");
  });

  it("follows the env's edition unless the app pins one", () => {
    expect(build(base).policy.edition).toBe("community");
    expect(build({ ...base, HOLONS_EDITION: "org" }).policy.edition).toBe("org");
    expect(build({ ...base, HOLONS_EDITION: "community" }, web, { edition: "org" }).policy.edition).toBe("org");
    // Keys are derived in either edition unless KEY_CUSTODY names the signer.
    expect(build({ ...base, HOLONS_EDITION: "org" }).policy.keyCustody).toBe("derived");
  });

  it("refuses signer custody on a surface that signs as members", () => {
    const env = {
      ...base,
      KEY_CUSTODY: "signer",
      SIGNER_URL: "https://signer.example",
      SIGNER_API_SECRET: "s".repeat(32),
      SIGNER_PUBKEY: "a".repeat(64),
    };
    // The web may use the signer…
    expect(build(env, web).signer).not.toBeNull();
    // …the kiosk may not, and must not quietly derive from the secret instead.
    const ctx = build(env, kiosk, { signerCustody: false });
    expect(ctx.signer).toBeNull();
    expect(ctx.custody).toBeNull();
    expect(ctx.keys).toBeNull();
    expect(ctx.custodyError).toMatch(/KEY_CUSTODY=signer is not supported/);
    expect(ctx.warnings).toContain(ctx.custodyError);
    expect(custodyReady(ctx)).toBe(false);
  });

  it("keeps each app's sessions apart although they share AUTH_JWT_SECRET", async () => {
    const tg = { kind: "telegram" as const, profile: { id: "42" } };
    const k = build(base, kiosk);
    const w = build(base, web);
    const { token } = await mintSession(tg, k.session);
    expect((await readSession(token, k.session))?.identity).toEqual(tg);
    expect(await readSession(token, w.session)).toBeNull();
  });
});
