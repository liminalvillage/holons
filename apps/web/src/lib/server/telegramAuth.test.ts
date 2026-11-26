// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { buildAuthorizationUrl } from "./telegramAuth";
import { generatePkce, generateState } from "./auth/oidc";

describe("PKCE", () => {
  it("derives the S256 challenge from the verifier", () => {
    const { verifier, challenge } = generatePkce();
    const expected = createHash("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe(expected);
    expect(verifier.length).toBeGreaterThanOrEqual(43); // 32 bytes base64url
  });

  it("produces a fresh verifier each call", () => {
    expect(generatePkce().verifier).not.toBe(generatePkce().verifier);
    expect(generateState()).not.toBe(generateState());
  });
});

describe("buildAuthorizationUrl", () => {
  it("targets oauth.telegram.org with the required OIDC params", () => {
    const url = new URL(
      buildAuthorizationUrl({
        clientId: "6152474485",
        redirectUri: "https://app.example.com/api/auth/telegram/callback",
        state: "st4te",
        codeChallenge: "chall",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://oauth.telegram.org/auth");
    expect(url.searchParams.get("client_id")).toBe("6152474485");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://app.example.com/api/auth/telegram/callback",
    );
    expect(url.searchParams.get("scope")).toContain("openid");
    expect(url.searchParams.get("state")).toBe("st4te");
    expect(url.searchParams.get("code_challenge")).toBe("chall");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("encodes the scope separator as %20 (Telegram reads + literally)", () => {
    const raw = buildAuthorizationUrl({
      clientId: "1",
      redirectUri: "https://a.example/cb",
      state: "s",
      codeChallenge: "c",
    });
    expect(raw).toContain("scope=openid%20profile");
    expect(raw).not.toContain("+");
  });
});
