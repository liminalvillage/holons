// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import { TABLES, errorText, pickLang, t, type Key } from "./i18n";

const slots = (s: string) =>
  [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("the words of Holons ID", () => {
  it("every language says everything, with the same slots", () => {
    const keys = Object.keys(TABLES.en) as Key[];
    for (const lang of ["it", "es"] as const) {
      expect(Object.keys(TABLES[lang]).sort()).toEqual([...keys].sort());
      for (const k of keys) {
        expect(TABLES[lang][k].trim(), `${lang} ${k}`).not.toBe("");
        expect(slots(TABLES[lang][k]), `${lang} ${k}`).toEqual(
          slots(TABLES.en[k]),
        );
      }
    }
  });

  it("fills slots, and leaves none showing", () => {
    expect(t("en", "signin.title", { app: "KronOS" })).toBe(
      "Sign in to KronOS",
    );
    expect(t("it", "signin.title", { app: "KronOS" })).toBe("Accedi a KronOS");
    expect(t("es", "err.wrong", { left: 3 })).toContain("3");
    expect(t("en", "continue.go")).not.toContain("{");
  });

  it("picks the first language it speaks", () => {
    expect(pickLang(null, undefined, "it-IT,it;q=0.9,en;q=0.8")).toBe("it");
    expect(pickLang("es", "it", "en")).toBe("es");
    expect(pickLang("de", null, "fr-FR")).toBe("en");
    expect(pickLang("de fr it")).toBe("it");
    expect(pickLang()).toBe("en");
  });

  it("has words for the errors actions return, and none for what it does not know", () => {
    for (const code of [
      "bad-email",
      "rate",
      "wrong",
      "locked",
      "expired",
      "used",
      "stale",
      "last",
      "in-use",
      "gone",
    ])
      expect(errorText("en", code, { left: 2 })).not.toBe("");
    expect(errorText("en", "nonsense")).toBe("");
    expect(errorText("en", undefined)).toBe("");
  });
});
