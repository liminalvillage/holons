// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { sealNativeHandoff, openNativeHandoff } from "./native.js";
import {
  appCorsHeaders,
  appOffers,
  appOrigins,
  appRedirect,
  appReturnUrl,
  authorizeRequest,
  challengeOf,
  openAppCode,
  parseAppClients,
  sealAppCode,
} from "./clients.js";

const SECRET = "test-jwt-secret-of-some-length-0123456789";
const quiet = () => {};
const CLIENTS = parseAppClients(
  JSON.stringify({
    kronos: {
      name: "KronOS",
      redirects: ["https://kronos.example.org/"],
      custody: "device",
      firstParty: true,
    },
    "kronos-ios": {
      name: "KronOS",
      native: true,
      redirects: ["https://kronos.example.org/app/auth"],
      custody: "device",
      firstParty: true,
      methods: ["email"],
    },
    // Holds the key and returns through a scheme any app can claim: left out.
    "kronos-scheme": {
      name: "KronOS",
      redirects: ["it.rigenerativa.kronos://auth"],
      custody: "device",
      firstParty: true,
    },
    notes: { name: "Notes", redirects: ["https://notes.example/cb"] },
    // Another's phone app: a scheme is fine for a signer connection.
    "notes-phone": { name: "Notes", redirects: ["example.notes://auth"] },
    "bad id!": { name: "x", redirects: ["https://x.example/"] },
    query: { name: "y", redirects: ["https://y.example/?q=1"] },
    halfgood: {
      name: "z",
      redirects: ["https://z.example/", "https://z.example/#frag"],
    },
    greedy: {
      name: "Greedy",
      redirects: ["https://greedy.example/"],
      custody: "device",
    },
    plainhttp: { name: "h", redirects: ["http://h.example/"] },
    script: { name: "s", redirects: ["javascript://alert(1)"] },
    dev: { name: "Dev", redirects: ["http://localhost:5373/"] },
  }),
  quiet,
);
const verifier = () => randomBytes(32).toString("base64url");

describe("HOLONS_APP_CLIENTS", () => {
  it("keeps only well-formed apps", () => {
    expect([...CLIENTS.keys()].sort()).toEqual([
      "dev",
      "kronos",
      "kronos-ios",
      "notes",
      "notes-phone",
    ]);
    expect(parseAppClients("not json", quiet).size).toBe(0);
    expect(parseAppClients(undefined).size).toBe(0);
  });

  it("an app is another's, and signs through the signer, unless the deploy says it is ours", () => {
    expect(CLIENTS.get("notes")).toMatchObject({
      custody: "signer",
      firstParty: false,
      methods: null,
    });
    expect(CLIENTS.get("kronos")).toMatchObject({
      custody: "device",
      firstParty: true,
    });
  });

  it("never lets an app that is not ours ask for the key", () => {
    const said: string[] = [];
    const parsed = parseAppClients(
      JSON.stringify({
        greedy: {
          name: "Greedy",
          redirects: ["https://greedy.example/"],
          custody: "device",
        },
      }),
      (m) => said.push(m),
    );
    expect(parsed.size).toBe(0);
    expect(said.join()).toMatch(/only one of our own apps/);
  });

  it("matches a redirect exactly, never by prefix", () => {
    expect(
      appRedirect(CLIENTS, "kronos", "https://kronos.example.org/")?.app.name,
    ).toBe("KronOS");
    expect(
      appRedirect(CLIENTS, "kronos-ios", "https://kronos.example.org/app/auth"),
    ).not.toBeNull();
    expect(
      appRedirect(CLIENTS, "notes-phone", "example.notes://auth"),
    ).not.toBeNull();
    for (const bad of [
      "https://kronos.example.org/evil",
      "https://kronos.example.org/?next=x",
      "https://kronos.example.org.evil.com/",
      "https://kronos.example.org",
      "http://kronos.example.org/",
      "it.rigenerativa.kronos://auth",
    ])
      expect(appRedirect(CLIENTS, "kronos", bad)).toBeNull();
    expect(
      appRedirect(CLIENTS, "notes-phone", "example.notes://auth/x"),
    ).toBeNull();
    // The scheme is not the phone app's way back, even though it is KronOS's.
    expect(
      appRedirect(CLIENTS, "kronos-ios", "it.rigenerativa.kronos://auth"),
    ).toBeNull();
    expect(
      appRedirect(CLIENTS, "other", "https://kronos.example.org/"),
    ).toBeNull();
  });

  it("shows an app only the sign-in methods it lists", () => {
    expect(appOffers(CLIENTS.get("kronos")!, "google")).toBe(true);
    expect(appOffers(CLIENTS.get("kronos-ios")!, "email")).toBe(true);
    expect(appOffers(CLIENTS.get("kronos-ios")!, "google")).toBe(false);
    expect(appOffers(CLIENTS.get("kronos-ios")!, "telegram")).toBe(false);
  });

  it("an app that holds the key never returns through a scheme, except on a developer's machine", () => {
    const entry = JSON.stringify({
      "kronos-app": {
        name: "KronOS",
        redirects: ["it.rigenerativa.kronos://auth"],
        custody: "device",
        firstParty: true,
      },
    });
    const said: string[] = [];
    expect(parseAppClients(entry, (m) => said.push(m)).size).toBe(0);
    expect(said.join()).toMatch(/https link the phone verifies/);
    const dev = parseAppClients(entry, quiet, { devSchemes: true });
    expect(dev.get("kronos-app")).toMatchObject({
      native: true,
      custody: "device",
    });
  });

  it("knows a phone app by what the entry says, or by its scheme", () => {
    expect(CLIENTS.get("kronos-ios")?.native).toBe(true);
    expect(CLIENTS.get("notes-phone")?.native).toBe(true);
    expect(CLIENTS.get("kronos")?.native).toBe(false);
    expect(
      parseAppClients(
        JSON.stringify({
          a: { name: "A", native: "yes", redirects: ["https://a.example/"] },
        }),
        quiet,
      ).size,
    ).toBe(0);
  });

  it("answers CORS for the web apps' origins, and for the device's when a phone app is listed — never for the site a phone app's link names", () => {
    const origins = appOrigins(CLIENTS);
    expect([...origins].sort()).toEqual([
      "capacitor://localhost",
      "http://localhost:5373",
      "https://kronos.example.org",
      "https://localhost",
      "https://notes.example",
    ]);
    expect(
      appCorsHeaders(origins, "https://kronos.example.org")[
        "Access-Control-Allow-Origin"
      ],
    ).toBe("https://kronos.example.org");
    expect(appCorsHeaders(origins, "https://evil.example")).toEqual({});
    expect(appCorsHeaders(origins, null)).toEqual({});
    // kronos-ios returns to kronos.example.org/app/auth, which is also the
    // web app's origin here; a phone app alone adds only the device origins.
    const phoneOnly = appOrigins(
      parseAppClients(
        JSON.stringify({
          p: {
            name: "P",
            native: true,
            redirects: ["https://links.example/app/auth"],
          },
        }),
      ),
    );
    expect([...phoneOnly].sort()).toEqual([
      "capacitor://localhost",
      "https://localhost",
    ]);
    // No native app configured: the device origins get nothing.
    const webOnly = appOrigins(
      parseAppClients(
        JSON.stringify({ a: { name: "A", redirects: ["https://a.example/"] } }),
      ),
    );
    expect(appCorsHeaders(webOnly, "capacitor://localhost")).toEqual({});
  });
});

describe("/authorize", () => {
  const ask = (over: Record<string, string | null> = {}) => {
    const q = new URLSearchParams({
      client_id: "kronos",
      redirect_uri: "https://kronos.example.org/",
      response_type: "code",
      code_challenge: challengeOf(verifier()),
      code_challenge_method: "S256",
      state: "s1",
    });
    for (const [k, v] of Object.entries(over))
      v === null ? q.delete(k) : q.set(k, v);
    return authorizeRequest(CLIENTS, q);
  };

  it("accepts a code + PKCE request from a known app", () => {
    const v = ask({ login_hint: " ann@example.org ", method: "Google" });
    if (!v.ok) throw new Error(v.reason);
    expect(v.request).toMatchObject({
      redirect: "https://kronos.example.org/",
      state: "s1",
      loginHint: "ann@example.org",
      method: "google",
    });
    expect(v.request.app.id).toBe("kronos");
  });

  it("never names a redirect to go back to for an unknown app or redirect", () => {
    expect(ask({ client_id: "nope" })).toEqual({ ok: false, reason: "client" });
    expect(ask({ redirect_uri: "https://evil.example/" })).toEqual({
      ok: false,
      reason: "client",
    });
    expect(ask({ redirect_uri: null })).toEqual({ ok: false, reason: "client" });
  });

  it("sends the app's own mistakes back to its redirect", () => {
    const mistakes: Record<string, string | null>[] = [
      { response_type: "token" },
      { code_challenge_method: "plain" },
      { code_challenge: "short" },
      { code_challenge: null },
    ];
    for (const over of mistakes)
      expect(ask(over)).toEqual({
        ok: false,
        reason: "invalid_request",
        redirect: "https://kronos.example.org/",
        state: "s1",
      });
    expect(ask({ state: "has space" })).toEqual({
      ok: false,
      reason: "invalid_request",
      redirect: "https://kronos.example.org/",
    });
  });

  it("drops a method the app may not show", () => {
    const v = ask({
      client_id: "kronos-ios",
      redirect_uri: "https://kronos.example.org/app/auth",
      method: "google",
    });
    if (!v.ok) throw new Error(v.reason);
    expect(v.request.method).toBeUndefined();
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
    const opened = await openAppCode(code, { ...want, verifier: v }, SECRET, 1100);
    expect(opened).toMatchObject({ token: "tok", expiresAt: 1120 });
    expect(opened!.id).toMatch(/^appcode:/);
    // The same code names itself the same way each time, so it can be burnt.
    expect(
      (await openAppCode(code, { ...want, verifier: v }, SECRET, 1101))!.id,
    ).toBe(opened!.id);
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

  it("two codes for the same sign-in are two codes", async () => {
    const v = verifier();
    const grant = { token: "tok", ...want, challenge: challengeOf(v) };
    const a = await openAppCode(await sealAppCode(grant, SECRET), { ...want, verifier: v }, SECRET);
    const b = await openAppCode(await sealAppCode(grant, SECRET), { ...want, verifier: v }, SECRET);
    expect(a!.id).not.toBe(b!.id);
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

  it("go back with the app's state, under OAuth's names", () => {
    const u = new URL(
      appReturnUrl("https://kronos.example.org/", { code: "c", state: "s1" }),
    );
    expect(u.searchParams.get("code")).toBe("c");
    expect(u.searchParams.get("state")).toBe("s1");
    expect(
      appReturnUrl("it.rigenerativa.kronos://auth", {
        error: "access_denied",
        state: "s",
      }),
    ).toBe("it.rigenerativa.kronos://auth?error=access_denied&state=s");
  });
});
