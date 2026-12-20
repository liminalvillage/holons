// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it as spec } from "vitest";
import { shortId } from "@holons/core/identity";
import {
  nameRetryDelay,
  parsePendingNames,
  pendingShown,
  withPendingName,
} from "./ownName";

const PK = "ab".repeat(32);

describe("a name waiting to be published", () => {
  spec("is filed under its key and read back as given", () => {
    const all = withPendingName(
      {},
      PK.toUpperCase(),
      { first_name: "Ada" },
      "set",
      7,
    );
    expect(all).toEqual({
      [PK]: { patch: { first_name: "Ada" }, mode: "set", at: 7 },
    });
    expect(parsePendingNames(JSON.stringify(all))).toEqual(all);
    expect(pendingShown(all[PK], PK)).toBe("Ada");
  });

  spec("a name only brought along never replaces one the person typed", () => {
    const typed = withPendingName({}, PK, { first_name: "Ada" }, "set", 1);
    expect(
      withPendingName(
        typed,
        PK,
        { first_name: "Ada from Telegram" },
        "fill",
        2,
      ),
    ).toBe(typed);
    // The other way round, and a later word of their own, do replace it.
    const brought = withPendingName(
      {},
      PK,
      { first_name: "Tg", last_name: "Name" },
      "fill",
      1,
    );
    expect(pendingShown(brought[PK], PK)).toBe("Tg Name");
    expect(
      withPendingName(brought, PK, { first_name: "Ada" }, "set", 2)[PK].patch
        .first_name,
    ).toBe("Ada");
    expect(
      withPendingName(typed, PK, { first_name: "Countess" }, "set", 3)[PK].patch
        .first_name,
    ).toBe("Countess");
  });

  spec(
    "nothing is filed for an empty name, a stand-in for the key, or a bad key",
    () => {
      expect(withPendingName({}, PK, { first_name: "  " }, "set")).toEqual({});
      expect(
        withPendingName({}, PK, { first_name: shortId(PK) }, "set"),
      ).toEqual({});
      expect(
        withPendingName({}, "nobody", { first_name: "Ada" }, "set"),
      ).toEqual({});
    },
  );

  spec("junk on the device is dropped, not trusted", () => {
    expect(parsePendingNames(null)).toEqual({});
    expect(parsePendingNames("{")).toEqual({});
    expect(parsePendingNames("[1]")).toEqual({});
    expect(
      parsePendingNames(
        JSON.stringify({
          nobody: { patch: { first_name: "X" }, mode: "set", at: 1 },
          [PK]: { patch: { first_name: 4 }, mode: "set", at: 1 },
          ["cd".repeat(32)]: { patch: { first_name: "Bea" }, mode: "odd" },
        }),
      ),
    ).toEqual({
      ["cd".repeat(32)]: { patch: { first_name: "Bea" }, mode: "set", at: 0 },
    });
  });

  spec("is tried again sooner at first, then every five minutes", () => {
    expect([0, 1, 2, 3, 9].map(nameRetryDelay)).toEqual([
      4_000, 15_000, 60_000, 300_000, 300_000,
    ]);
  });
});
