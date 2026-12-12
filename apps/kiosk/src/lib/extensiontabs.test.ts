// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

const load = async () => ({ default: {} });

// What a build given two extensions serves (see @holons/core/extensions).
vi.mock("virtual:holons-view-extensions", () => ({
  modules: [
    {
      view: {
        id: "brain",
        label: { en: "Brain", it: "Cervello" },
        icon: "network",
        load,
      },
    },
    // A word the kiosk's own paths use is never an extension's to take.
    { views: [{ id: "lists", label: "Mine", load }] },
    { view: { id: "atlas", label: "Atlas", icon: "no-such-icon", load } },
  ],
}));

const stores = await import("./stores");
const { tabForPath } = await import("./tabroute");

describe("extension tabs", () => {
  it("join the strip after the kiosk's own tabs, with their own names", () => {
    const ids = stores.TABS.map((t) => t.id);
    expect(ids.slice(-2)).toEqual(["brain", "atlas"]);
    expect(ids).toContain("tasks");
    expect(ids.filter((id) => id === "lists")).toEqual([]);
    const brain = stores.TABS.find((t) => t.id === "brain")!;
    const t = (key: string) => `[${key}]`;
    expect(stores.tabLabel(brain, t, "it")).toBe("Cervello");
    expect(stores.tabLabel(brain, t, "es")).toBe("Brain");
    expect(stores.tabLabel(stores.TABS[0], t, "it")).toBe("[tabs.tasks]");
    expect(brain.icon).toBe("network");
    // An icon the catalogue does not hold falls back to the kiosk's default.
    expect(stores.TABS.find((t) => t.id === "atlas")!.icon).toBe("grid");
    expect(tabForPath("/liminal/brain")).toBe("brain");
    expect(tabForPath("/lists")).toBe("checklists");
  });

  it("show only where the holon has the screen, unless the caretaker chose", () => {
    const shown = () => get(stores.visibleTabs).map((t) => t.id);
    const offered = () => get(stores.hiddenTabs).map((t) => t.id);
    expect(shown()).not.toContain("brain");
    expect(offered()).toContain("brain");

    stores.extensionHas.set({ brain: true, atlas: false });
    expect(shown()).toContain("brain");
    expect(shown()).not.toContain("atlas");

    // The caretaker takes it off this device: the holon having it no longer shows it.
    stores.setTabShown("brain", false);
    expect(shown()).not.toContain("brain");
    // …and can put one on that the holon does not have yet.
    stores.setTabShown("atlas", true);
    expect(shown().at(-1)).toBe("atlas");

    // Another holon comes on screen: the answer starts over, the choices stay.
    stores.extensionHas.set({});
    expect(shown()).toContain("atlas");
    expect(shown()).not.toContain("brain");
  });
});
