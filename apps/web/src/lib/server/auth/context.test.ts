// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import {
  DEFAULT_PUBLIC_AUTH_CONFIG,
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
  it("an unchanged community deployment advertises exactly today's methods", () => {
    const ctx = build(BASE);
    expect(ctx.warnings).toEqual([]);
    expect(publicConfigOf(ctx)).toEqual(DEFAULT_PUBLIC_AUTH_CONFIG);
  });

  it("an org deployment offers email + OIDC only, no key export", () => {
    const ctx = build({
      ...BASE,
      ...SIGNER,
      HOLONS_EDITION: "org",
      EMAIL_TRANSPORT: "webhook",
      EMAIL_WEBHOOK_URL: "https://mail.example/hook",
      AUTH_OIDC_PROVIDERS: "google",
      AUTH_OIDC_GOOGLE_CLIENT_ID: "gid",
      AUTH_OIDC_GOOGLE_CLIENT_SECRET: "gsecret",
    });
    const pub = publicConfigOf(ctx);
    expect(pub.methods).toEqual(["email", "oidc"]);
    expect(pub.oidcProviders).toEqual([{ id: "google", label: "Google" }]);
    expect(pub.allowKeyExport).toBe(false);
    expect(JSON.stringify(pub)).not.toContain("gsecret");
    expect(JSON.stringify(pub)).not.toContain("gid");
    // Keys live in the signer: no derived custody is built at all.
    expect(ctx.custody).toBeNull();
    expect(ctx.signer?.signerPubkey).toBe("b".repeat(64));
  });

  it("an org deployment without its signer hides custodial sign-in (no fallback to derivation)", () => {
    const ctx = build({
      ...BASE,
      HOLONS_EDITION: "org",
      EMAIL_TRANSPORT: "webhook",
      EMAIL_WEBHOOK_URL: "https://mail.example/hook",
    });
    expect(ctx.signer).toBeNull();
    expect(ctx.custody).toBeNull();
    expect(ctx.custodyError).toMatch(/SIGNER_URL/);
    expect(publicConfigOf(ctx).methods).toEqual([]);
    expect(
      build({ ...BASE, ...SIGNER, HOLONS_EDITION: "org", SIGNER_PUBKEY: "x" })
        .custodyError,
    ).toMatch(/SIGNER_PUBKEY/);
  });

  it("hides custodial methods when custody or the JWT secret is missing", () => {
    const ctx = build({ ...BASE, NOSTR_DERIVATION_SECRET: "" });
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

  it("carries the edition's session lifetimes", () => {
    expect(
      build({ ...BASE, HOLONS_EDITION: "org" }).session.policy.absoluteTtlS,
    ).toBeGreaterThan(0);
    expect(build(BASE).session.policy.absoluteTtlS).toBe(0);
  });
});
