// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { sealNativeHandoff, openNativeHandoff } from "@holons/auth-server";
import {
  appCorsHeaders,
  appOrigins,
  appRedirect,
  appReturnUrl,
  challengeOf,
  openAppCode,
  parseAppClients,
  sealAppCode,
} from "./apps";

const SECRET = "test-jwt-secret-of-some-length-0123456789";
const CLIENTS = parseAppClients(
  JSON.stringify({
    kronos: {
      name: "KronOS",
      redirects: ["https://kronos.example.org/", "kronos://auth"],
    },
    "bad id!": { name: "x", redirects: ["https://x.example/"] },
    noredirects: { name: "y", redirects: ["https://y.example/?q=1"] },
  }),
);
const verifier = () => randomBytes(32).toString("base64url");

describe("HOLONS_APP_CLIENTS", () => {
  it("keeps only well-formed apps", () => {
    expect([...CLIENTS.keys()]).toEqual(["kronos"]);
    expect(parseAppClients("not json").size).toBe(0);
    expect(parseAppClients(undefined).size).toBe(0);
  });

  it("matches a redirect exactly, never by prefix", () => {
    expect(
      appRedirect(CLIENTS, "kronos", "https://kronos.example.org/")?.app.name,
    ).toBe("KronOS");
    expect(appRedirect(CLIENTS, "kronos", "kronos://auth")).not.toBeNull();
    for (const bad of [
      "https://kronos.example.org/evil",
      "https://kronos.example.org/?next=x",
      "https://kronos.example.org.evil.com/",
      "https://kronos.example.org",
      "http://kronos.example.org/",
      "kronos://auth/x",
    ])
      expect(appRedirect(CLIENTS, "kronos", bad)).toBeNull();
    expect(
      appRedirect(CLIENTS, "other", "https://kronos.example.org/"),
    ).toBeNull();
  });

  it("answers CORS for the apps' web origins only", () => {
    const origins = appOrigins(CLIENTS);
    expect([...origins]).toEqual(["https://kronos.example.org"]);
    expect(
      appCorsHeaders(origins, "https://kronos.example.org")[
        "Access-Control-Allow-Origin"
      ],
    ).toBe("https://kronos.example.org");
    expect(appCorsHeaders(origins, "https://evil.example")).toEqual({});
    expect(appCorsHeaders(origins, null)).toEqual({});
  });
});

describe("app codes", () => {
  const want = { app: "kronos", redirect: "https://kronos.example.org/" };

  it("open with the verifier, for the same app and redirect, while fresh", async () => {
    const v = verifier();
    const code = await sealAppCode(
      { token: "tok", ...want, challenge: challengeOf(v) },
      SECRET,
      1000,
    );
    expect(
      await openAppCode(code, { ...want, verifier: v }, SECRET, 1100),
    ).toBe("tok");
    expect(
      await openAppCode(code, { ...want, verifier: verifier() }, SECRET, 1100),
    ).toBeNull();
    expect(
      await openAppCode(code, { ...want, verifier: v }, SECRET, 1121),
    ).toBeNull();
    expect(
      await openAppCode(
        code,
        { ...want, app: "kairos", verifier: v },
        SECRET,
        1100,
      ),
    ).toBeNull();
    expect(
      await openAppCode(
        code,
        { ...want, redirect: "kronos://auth", verifier: v },
        SECRET,
        1100,
      ),
    ).toBeNull();
    expect(
      await openAppCode(code, { ...want, verifier: v }, SECRET + "x", 1100),
    ).toBeNull();
  });

  it("and a native-app handoff never open each other", async () => {
    const v = verifier();
    const code = await sealAppCode(
      { token: "tok", ...want, challenge: challengeOf(v) },
      SECRET,
    );
    expect(await openNativeHandoff(code, v, SECRET)).toBeNull();
    const handoff = await sealNativeHandoff(
      { token: "tok", expiresAt: 9e9 },
      challengeOf(v),
      SECRET,
    );
    expect(
      await openAppCode(handoff, { ...want, verifier: v }, SECRET),
    ).toBeNull();
  });

  it("go back with the app's state", () => {
    const u = new URL(
      appReturnUrl("https://kronos.example.org/", { code: "c", state: "s1" }),
    );
    expect(u.searchParams.get("holons_code")).toBe("c");
    expect(u.searchParams.get("state")).toBe("s1");
    expect(appReturnUrl("kronos://auth", { error: "denied", state: "s" })).toBe(
      "kronos://auth?holons_error=denied&state=s",
    );
  });
});
