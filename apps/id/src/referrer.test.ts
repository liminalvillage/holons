// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Every form here is a plain form post. Under "no-referrer" a browser sends
// it with `Origin: null`, and SvelteKit's production build answers "Cross-site
// POST form submissions are forbidden": nobody can allow an app. The page's
// own <meta> decides, over any header before it.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

describe("the referrer policy", () => {
  it("keeps the page's address from other sites and names our own origin to our own forms", () => {
    expect(read("./app.html")).toMatch(
      /<meta name="referrer" content="same-origin" \/>/,
    );
    expect(read("./hooks.server.ts")).toMatch(
      /set\("Referrer-Policy", "same-origin"\)/,
    );
    expect(read("../../../deploy/id/Caddyfile.snippet")).toMatch(
      /Referrer-Policy same-origin/,
    );
  });
});
