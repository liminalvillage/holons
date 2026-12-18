// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect, vi } from "vitest";
import { oidcProvidersFromEnv } from "@holons/core/auth";
import { buildOidcAuthorizationUrl, discover } from "./oidc.js";

const [google] = oidcProvidersFromEnv({
  AUTH_OIDC_PROVIDERS: "google",
  AUTH_OIDC_GOOGLE_CLIENT_ID: "gid",
  AUTH_OIDC_GOOGLE_CLIENT_SECRET: "gs",
}).providers;

describe("OIDC network helpers", () => {
  it("builds an authorization-code + PKCE + nonce request", () => {
    const u = new URL(
      buildOidcAuthorizationUrl({
        endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        clientId: "gid",
        redirectUri: "https://app.example/api/auth/oidc/google/callback",
        scope: "openid email profile",
        state: "st",
        nonce: "nn",
        codeChallenge: "cc",
      }),
    );
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("nonce")).toBe("nn");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("scope")).toBe("openid email profile");
  });

  it("refuses a discovery document with non-https endpoints", async () => {
    const provider = {
      ...google,
      discoveryUrl: "https://bad.example/.well-known/openid-configuration",
    };
    const fetchFn = vi.fn(async () =>
      Response.json({
        authorization_endpoint: "http://bad.example/auth",
        token_endpoint: "https://bad.example/token",
        jwks_uri: "https://bad.example/jwks",
      }),
    );
    await expect(
      discover(provider, fetchFn as unknown as typeof fetch),
    ).rejects.toThrow(/authorization_endpoint/);
  });

  it("caches a good discovery document", async () => {
    const provider = {
      ...google,
      discoveryUrl: "https://good.example/.well-known/openid-configuration",
    };
    const fetchFn = vi.fn(async () =>
      Response.json({
        authorization_endpoint: "https://good.example/auth",
        token_endpoint: "https://good.example/token",
        jwks_uri: "https://good.example/jwks",
      }),
    );
    const f = fetchFn as unknown as typeof fetch;
    expect((await discover(provider, f)).token_endpoint).toBe(
      "https://good.example/token",
    );
    await discover(provider, f);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
