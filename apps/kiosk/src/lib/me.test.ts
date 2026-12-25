// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

const KEY = "b".repeat(64);
const PROVIDER = "f".repeat(64);

vi.mock("./auth", async () => {
  const { writable } = await import("svelte/store");
  return { currentUser: writable(null) };
});
vi.mock("./holosphere", () => {
  const hs = {
    get: async (holon: string) =>
      holon === "P" ? { identityProviders: [PROVIDER] } : null,
    getAllGlobal: async () => [
      {
        provider: PROVIDER,
        identifier: "telegram:42",
        pubkeys: [KEY],
        createdAt: 1,
        eventId: "e",
      },
    ],
  };
  return { getHolosphere: async () => hs };
});

import { currentUser } from "./auth";
import { holonId } from "./stores";
import { isMe } from "./me";

const settle = () => new Promise((r) => setTimeout(r, 10));

describe("isMe", () => {
  beforeEach(() => {
    holonId.set("P");
    currentUser.set({ id: KEY } as never);
  });

  it("is nobody when signed out", () => {
    currentUser.set(null);
    expect(get(isMe)(42)).toBe(false);
    expect(get(isMe)(undefined)).toBe(false);
  });

  it("knows the signed-in id at once, and the person's other ids when read", async () => {
    let answer = false;
    const stop = isMe.subscribe((me) => (answer = me(42)));
    expect(get(isMe)(KEY)).toBe(true);
    expect(answer).toBe(false);
    await settle();
    expect(answer).toBe(true);
    expect(get(isMe)("9")).toBe(false);
    stop();
  });

  it("goes by the holon the card lives in", async () => {
    get(isMe)(42, "Q");
    get(isMe)(42, "P");
    await settle();
    expect(get(isMe)(42, "P")).toBe(true);
    expect(get(isMe)(42, "Q")).toBe(false); // trusts no provider
    holonId.set("Q");
    expect(get(isMe)(42)).toBe(false);
    expect(get(isMe)(42, "P")).toBe(true);
  });
});
