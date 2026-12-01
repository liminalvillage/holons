// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import {
  HANDOFF_TTL_S,
  bearerToken,
  isNativeChallenge,
  isNativeOrigin,
  nativeCallbackUrl,
  nativeChallengeOf,
  nativeCorsHeaders,
  nativeMagicHandoff,
  newNativeVerifier,
  openNativeHandoff,
  sealNativeHandoff,
} from "./native.js";

const SECRET = "test-secret-at-least-32-bytes-long-xxxxxxxx";
const session = { token: "header.payload.signature", expiresAt: 2_000_000_000 };

describe("native origins + CORS", () => {
  it("accepts only the Capacitor origins", () => {
    expect(isNativeOrigin("capacitor://localhost")).toBe(true);
    expect(isNativeOrigin("https://localhost")).toBe(true);
    expect(isNativeOrigin("http://localhost:5273")).toBe(false);
    expect(isNativeOrigin("https://evil.example")).toBe(false);
    expect(isNativeOrigin(null)).toBe(false);
  });

  it("answers CORS for a native origin, nothing for others", () => {
    const h = nativeCorsHeaders("capacitor://localhost");
    expect(h["Access-Control-Allow-Origin"]).toBe("capacitor://localhost");
    expect(h["Access-Control-Allow-Headers"]).toMatch(/Authorization/);
    expect(h["Access-Control-Allow-Credentials"]).toBeUndefined();
    expect(nativeCorsHeaders("https://evil.example")).toEqual({});
  });

  it("reads a bearer token", () => {
    expect(bearerToken("Bearer abc.def.ghijklmnopqrstu")).toBe(
      "abc.def.ghijklmnopqrstu",
    );
    expect(bearerToken("Basic abc")).toBeNull();
    expect(bearerToken(undefined)).toBeNull();
  });
});

describe("native handoff", () => {
  it("round-trips with the right verifier", async () => {
    const verifier = newNativeVerifier();
    const challenge = nativeChallengeOf(verifier);
    expect(isNativeChallenge(challenge)).toBe(true);
    const sealed = await sealNativeHandoff(session, challenge, SECRET, 1000);
    expect(sealed).not.toContain(session.token);
    expect(await openNativeHandoff(sealed, verifier, SECRET, 1001)).toEqual(
      session,
    );
  });

  it("refuses a wrong verifier, an expired handoff, another secret", async () => {
    const verifier = newNativeVerifier();
    const sealed = await sealNativeHandoff(
      session,
      nativeChallengeOf(verifier),
      SECRET,
      1000,
    );
    expect(
      await openNativeHandoff(sealed, newNativeVerifier(), SECRET, 1001),
    ).toBeNull();
    expect(
      await openNativeHandoff(sealed, verifier, SECRET, 1001 + HANDOFF_TTL_S),
    ).toBeNull();
    expect(
      await openNativeHandoff(sealed, verifier, SECRET + "x", 1001),
    ).toBeNull();
    expect(await openNativeHandoff("garbage", verifier, SECRET)).toBeNull();
  });

  it("refuses a malformed challenge and scheme", async () => {
    await expect(sealNativeHandoff(session, "short", SECRET)).rejects.toThrow();
    expect(() => nativeCallbackUrl("https://evil", "x")).toThrow();
    expect(nativeCallbackUrl("it.rigenerativa.holons", "a+b")).toBe(
      "it.rigenerativa.holons://auth/callback?handoff=a%2Bb",
    );
  });
});

describe("magic link requested from the app", () => {
  it("yields a handoff only the requesting app can redeem, and its deep link", async () => {
    const verifier = newNativeVerifier();
    const { handoff, open } = await nativeMagicHandoff(
      session,
      nativeChallengeOf(verifier),
      SECRET,
      "it.rigenerativa.holons",
    );
    expect(open).toBe(
      `it.rigenerativa.holons://auth/callback?handoff=${encodeURIComponent(handoff)}`,
    );
    expect(handoff).not.toContain(session.token);
    expect(await openNativeHandoff(handoff, verifier, SECRET)).toEqual(session);
    expect(await openNativeHandoff(handoff, newNativeVerifier(), SECRET)).toBeNull();
  });
});
