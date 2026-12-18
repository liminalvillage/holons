// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import {
  BUSINESS_SESSION_POLICY,
  createMemoryRevocationStore,
} from "@holons/core/auth";
import { buildAuthContext, publicConfigOf } from "./context";

const store = createMemoryRevocationStore();
const build = (env: Record<string, string>, production = true) =>
  buildAuthContext(env, { production, store });

const BASE = {
  AUTH_JWT_SECRET: "j".repeat(48),
  NOSTR_DERIVATION_SECRET: "s".repeat(32),
  TELEGRAM_OIDC_CLIENT_ID: "123",
  TELEGRAM_OIDC_CLIENT_SECRET: "tg",
};
const SIGNER = {
  SIGNER_URL: "http://10.0.0.5:7790",
  SIGNER_API_SECRET: "a".repeat(48),
  SIGNER_PUBKEY: "b".repeat(64),
};

describe("buildAuthContext / publicConfigOf", () => {
  it("the web is always the org edition, whatever HOLONS_EDITION says", () => {
    for (const edition of [undefined, "community", "org"]) {
      const ctx = build(edition ? { ...BASE, HOLONS_EDITION: edition } : BASE);
      expect(ctx.policy.edition).toBe("org");
      expect(ctx.policy.custodialOnly).toBe(false);
      expect(ctx.policy.keyCustody).toBe("signer");
      // No Telegram by default; no signer, so no custodial sign-in. The key
      // ways in (Holons ID hands the key over, passkey, own key) stay.
      expect(publicConfigOf(ctx)).toEqual({
        edition: "org",
        custodialOnly: false,
        methods: ["passkey", "nostr"],
        oidcProviders: [],
        allowKeyExport: true,
      });
    }
  });

  it("offers email + OIDC beside the key ways in", () => {
    const ctx = build({
      ...BASE,
      ...SIGNER,
      EMAIL_TRANSPORT: "webhook",
      EMAIL_WEBHOOK_URL: "https://mail.example/hook",
      AUTH_OIDC_PROVIDERS: "google",
      AUTH_OIDC_GOOGLE_CLIENT_ID: "gid",
      AUTH_OIDC_GOOGLE_CLIENT_SECRET: "gsecret",
    });
    const pub = publicConfigOf(ctx);
    expect(pub.methods).toEqual(["email", "oidc", "passkey", "nostr"]);
    expect(pub.oidcProviders).toEqual([{ id: "google", label: "Google" }]);
    expect(pub.allowKeyExport).toBe(true);
    expect(JSON.stringify(pub)).not.toContain("gsecret");
    expect(JSON.stringify(pub)).not.toContain("gid");
    // Keys live in the signer: no derived custody is built at all.
    expect(ctx.custody).toBeNull();
    expect(ctx.signer?.signerPubkey).toBe("b".repeat(64));
  });

  it("without its signer hides custodial sign-in (no fallback to derivation)", () => {
    const ctx = build({
      ...BASE,
      EMAIL_TRANSPORT: "webhook",
      EMAIL_WEBHOOK_URL: "https://mail.example/hook",
    });
    expect(ctx.signer).toBeNull();
    expect(ctx.custody).toBeNull();
    expect(ctx.custodyError).toMatch(/SIGNER_URL/);
    expect(publicConfigOf(ctx).methods).toEqual(["passkey", "nostr"]);
    expect(
      build({ ...BASE, ...SIGNER, SIGNER_PUBKEY: "x" }).custodyError,
    ).toMatch(/SIGNER_PUBKEY/);
  });

  // A deployment may opt back into derived custody and self-custody methods.
  const OPEN = {
    KEY_CUSTODY: "env",
    AUTH_CUSTODIAL_ONLY: "false",
    AUTH_METHODS: "telegram,passkey,nostr,ethereum",
  };

  it("an opted-in deployment offers exactly the listed methods", () => {
    const ctx = build({ ...BASE, ...OPEN });
    expect(ctx.warnings).toEqual([]);
    expect(publicConfigOf(ctx).methods).toEqual([
      "telegram",
      "passkey",
      "nostr",
      "ethereum",
    ]);
  });

  it("hides custodial methods when custody or the JWT secret is missing", () => {
    const ctx = build({ ...BASE, ...OPEN, NOSTR_DERIVATION_SECRET: "" });
    expect(ctx.custody).toBeNull();
    expect(publicConfigOf(ctx).methods).toEqual([
      "passkey",
      "nostr",
      "ethereum",
    ]);
  });

  it("reports a KMS adapter with no client instead of throwing", () => {
    const ctx = build({
      ...BASE,
      KEY_CUSTODY: "aws-kms",
      KEY_CUSTODY_KMS_KEY_ID: "arn:aws:kms:eu-west-1:1:key/x",
    });
    expect(ctx.custody).toBeNull();
    expect(ctx.custodyError).toMatch(/no AWS KMS client/);
    expect(ctx.warnings).toContain(ctx.custodyError);
  });

  it("refuses the console mail transport in production", () => {
    expect(build({ ...BASE, EMAIL_TRANSPORT: "console" }).email).toBeNull();
    expect(
      build({ ...BASE, EMAIL_TRANSPORT: "console" }, false).email,
    ).not.toBeNull();
  });

  it("carries the Business session lifetimes", () => {
    for (const env of [BASE, { ...BASE, HOLONS_EDITION: "community" }]) {
      expect(build(env).session.policy).toEqual(BUSINESS_SESSION_POLICY);
    }
  });
});
