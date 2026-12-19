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
};

describe("buildAuthContext / publicConfigOf", () => {
  it("the web is always the org edition, whatever HOLONS_EDITION says", () => {
    for (const edition of [undefined, "community", "org"]) {
      const ctx = build(edition ? { ...BASE, HOLONS_EDITION: edition } : BASE);
      expect(ctx.policy.edition).toBe("org");
      expect(ctx.policy.custodialOnly).toBe(false);
      expect(ctx.policy.keyCustody).toBe("derived");
      expect(publicConfigOf(ctx)).toEqual({
        edition: "org",
        custodialOnly: false,
        methods: ["passkey", "nostr"],
        oidcProviders: [],
        allowKeyExport: true,
      });
    }
  });

  it("offers only key sign-in, whatever else the env configures", () => {
    const ctx = build({
      ...BASE,
      EMAIL_TRANSPORT: "webhook",
      EMAIL_WEBHOOK_URL: "https://mail.example/hook",
      AUTH_OIDC_PROVIDERS: "google",
      AUTH_OIDC_GOOGLE_CLIENT_ID: "gid",
      AUTH_OIDC_GOOGLE_CLIENT_SECRET: "gsecret",
      AUTH_METHODS: "email,oidc,telegram,whatsapp,ethereum,passkey,nostr",
    });
    expect(publicConfigOf(ctx).methods).toEqual(["passkey", "nostr"]);
    expect(JSON.stringify(publicConfigOf(ctx))).not.toContain("gsecret");
  });

  it("a method list narrows the two key ways in, down to none", () => {
    expect(
      publicConfigOf(build({ ...BASE, AUTH_METHODS: "nostr" })).methods,
    ).toEqual(["nostr"]);
    expect(
      publicConfigOf(build({ ...BASE, AUTH_METHODS: "email" })).methods,
    ).toEqual([]);
  });

  it("derives only the server's own keys, from the deployment's secret", () => {
    expect(build(BASE).custody).not.toBeNull();
    const none = build({ ...BASE, NOSTR_DERIVATION_SECRET: "" });
    expect(none.custody).toBeNull();
    // Key sign-in needs no custody.
    expect(publicConfigOf(none).methods).toEqual(["passkey", "nostr"]);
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

  it("carries the Business session lifetimes", () => {
    for (const env of [BASE, { ...BASE, HOLONS_EDITION: "community" }]) {
      expect(build(env).session.policy).toEqual(BUSINESS_SESSION_POLICY);
    }
  });
});
