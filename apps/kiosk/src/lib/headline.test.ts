// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { headline } from "./headline";

describe("headline", () => {
  it("keeps a one-sentence title whole", () => {
    expect(headline("Water the tomatoes")).toBe("Water the tomatoes");
    expect(headline("Water the tomatoes.")).toBe("Water the tomatoes.");
  });

  it("shows the whole first sentence of a message, marking what follows", () => {
    expect(
      headline(
        "The greenhouse door is stuck again. Can someone bring oil? Thanks!",
      ),
    ).toBe("The greenhouse door is stuck again. …");
  });

  it("ends at the first line break", () => {
    expect(headline("Fix the pump\nIt leaks near the valve")).toBe(
      "Fix the pump …",
    );
  });

  it("does not split inside a URL or a number", () => {
    expect(headline("Update holons.io with the 2.5 release notes")).toBe(
      "Update holons.io with the 2.5 release notes",
    );
  });

  it("handles an empty title", () => {
    expect(headline("")).toBe("");
    expect(headline(undefined)).toBe("");
  });
});
