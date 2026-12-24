// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, expect, test, vi } from "vitest";
import { get } from "svelte/store";

const KEY = "a".repeat(64);
const hs = {
  getAll: vi.fn(async (): Promise<unknown> => []),
  getAllGlobal: vi.fn(async (): Promise<unknown> => []),
};
vi.mock("$lib/holosphere", () => ({ getHolosphere: async () => hs }));

import { loadMembers, members } from "./members";

beforeEach(() => {
  hs.getAll.mockReset();
});

describe("loadMembers", () => {
  // The picker offers what this returns: someone listed under their Telegram
  // id and again under their own key could be put on a card twice.
  test("offers a person once, under the id the holon knows them by", async () => {
    const ada = { id: 7, first_name: "Ada", linkedKeys: [KEY] };
    hs.getAll.mockResolvedValue([ada, { id: KEY, first_name: "Ada" }]);
    expect(await loadMembers("-100", true)).toEqual([ada]);
    expect(get(members)).toEqual([ada]);
  });

  test("lists nobody when the roster cannot be read", async () => {
    hs.getAll.mockRejectedValue(new Error("offline"));
    expect(await loadMembers("-200", true)).toEqual([]);
  });
});
