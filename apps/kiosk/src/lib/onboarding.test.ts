// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it as spec, vi } from "vitest";

// What the relay says about the key: its onboarding view in the holon.
const relay = vi.hoisted(() => ({ view: null as unknown }));
vi.mock("./holosphere", () => ({ getHolosphere: async () => ({}) }));
vi.mock("@holons/core/protocol", async (orig) => ({
  ...(await orig<typeof import("@holons/core/protocol")>()),
  holonMembers: async () => new Set<string>(),
}));
vi.mock("@holons/core/onboarding", async (orig) => ({
  ...(await orig<typeof import("@holons/core/onboarding")>()),
  readOnboarding: async () => ({ enabled: true, steps: [] }),
  onboardingView: async () => relay.view,
}));

import { loadMyOnboarding } from "./onboarding";
import { sessionKeyPub } from "./sessionKey";

describe("the newcomer's own onboarding", () => {
  spec("a declined request reads as declined, not as walking", async () => {
    sessionKeyPub.set("a".repeat(64));
    relay.view = { status: "declined", holon: "-100", steps: [] };
    expect(await loadMyOnboarding("-100")).toMatchObject({
      state: "declined",
    });
  });
});
