// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import { signMediaUrl } from "@holons/core/auth";
import { isMediaRoute, mediaGrantFor, mediaUrlAuthorized } from "./media.js";
import type { SessionIdentity } from "./session.js";

const SECRET = "test-secret-at-least-32-bytes-long-xxxxxxxx";
const T = 1_900_000_000;
const DEPLOY = "https://dashboard.example.org";
const ada: SessionIdentity = {
  kind: "custodial",
  provider: "email",
  subject: "ada@example.coop",
  profile: { email: "ada@example.coop" },
};
const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJlbWFpbDphZGEifQ.c2lnbmF0dXJl";

const authorized = (url: string, now = T + 5, secret = SECRET) =>
  mediaUrlAuthorized(new URL(url, DEPLOY), secret, now);

describe("media grants", () => {
  it("needs a verified session and a secret", () => {
    expect(mediaGrantFor(null, SECRET, T)).toBeNull();
    expect(mediaGrantFor(ada, "", T)).toBeNull();
    expect(mediaGrantFor(ada, SECRET, T)).not.toBeNull();
  });

  it("never carries the session subject or token", () => {
    const grant = JSON.stringify(mediaGrantFor(ada, SECRET, T));
    expect(grant).not.toContain("ada");
    expect(grant).not.toContain(token);
  });

  it("an app-signed avatar / image URL is let through", () => {
    const g = mediaGrantFor(ada, SECRET, T)!;
    expect(authorized(signMediaUrl("/api/avatar?user_id=42", g, T))).toBe(true);
    expect(
      authorized(signMediaUrl(`${DEPLOY}/api/image?file_id=AgACAgQAAxk`, g, T)),
    ).toBe(true);
  });

  it("scope: media routes only, never a session for anything else", () => {
    const g = mediaGrantFor(ada, SECRET, T)!;
    const signed = new URL(signMediaUrl("/api/avatar?user_id=42", g, T), DEPLOY);
    for (const path of ["/api/ai", "/api/ical-proxy", "/api/auth/session"]) {
      const u = new URL(signed);
      u.pathname = path;
      expect(authorized(u.href)).toBe(false);
    }
    expect(isMediaRoute("/api/avatar")).toBe(true);
    expect(isMediaRoute("/api/avatar/x")).toBe(false);
  });

  it("refuses unsigned, expired and other-deploy URLs", () => {
    const g = mediaGrantFor(ada, SECRET, T)!;
    const url = signMediaUrl("/api/avatar?user_id=42", g, T);
    expect(authorized("/api/avatar?user_id=42")).toBe(false);
    expect(authorized(url, g.exp + 1)).toBe(false);
    expect(authorized(url, T, "another-deploy-secret-another-deploy-secret")).toBe(false);
    expect(authorized(url, T, "")).toBe(false);
  });
});
