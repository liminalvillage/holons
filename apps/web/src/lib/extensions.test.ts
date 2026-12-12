// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";

const load = async () => ({ default: {} });

// What a build given one extension serves (see @holons/core/extensions).
vi.mock("virtual:holons-view-extensions", () => ({
  modules: [
    { view: { id: "brain", label: { en: "Brain", it: "Cervello" }, load } },
    { view: { id: "Not An Id", label: "x", load } },
  ],
}));
vi.mock("../dashboard/sidebar/icons/ExtensionIcon.svelte", () => ({
  default: {},
}));

const { EXTENSION_VIEWS, extensionNav, extensionOf } =
  await import("./extensions");

describe("extension pages", () => {
  it("live under their own segment, named for the navigation", () => {
    expect(EXTENSION_VIEWS.map((v) => v.id)).toEqual(["brain"]);
    expect(extensionNav.map((n) => [n.title, n.link])).toEqual([
      ["Brain", "/x/brain"],
    ]);
    expect(extensionOf("brain")?.id).toBe("brain");
    expect(extensionOf("tasks")).toBeNull();
    expect(extensionOf(undefined)).toBeNull();
  });
});
