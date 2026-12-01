// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from "vitest";
import { get } from "svelte/store";
import {
  buildBlockEntry,
  buildHideEntry,
  withdrawEntry,
} from "@holons/core/moderation";
import type { Quest } from "@holons/core/tasks";
import type { LibraryItem } from "@holons/core/library";
import {
  holonId,
  moderationEntries,
  rawLibrary,
  rawQuests,
  viewLibrary,
  viewQuests,
} from "./stores";

describe("the boards read the lenses through the person's moderation", () => {
  it("drops a blocked person's cards and faces, and hidden cards; unblock brings them back", () => {
    holonId.set("H");
    rawQuests.set([
      {
        id: "a",
        title: "Mine",
        initiator: { id: 1 },
        participants: [{ id: 42 }, { id: 2 }],
      },
      { id: "b", title: "Theirs", initiator: { id: 42 } },
      {
        id: "c",
        title: "Reported",
        initiator: { id: 3 },
        _federation: { origin: "P" },
      },
    ] as unknown as Quest[]);
    rawLibrary.set([{ id: "t", createdBy: 42 }] as unknown as LibraryItem[]);
    expect(get(viewQuests).map((q) => q.id)).toEqual(["a", "b", "c"]);

    const block = buildBlockEntry(42, { now: 1 });
    moderationEntries.set([
      block,
      buildHideEntry({ holon: "P", lens: "quests", key: "c" }, { now: 1 }),
    ]);
    const shown = get(viewQuests);
    expect(shown.map((q) => q.id)).toEqual(["a"]);
    expect(shown[0].participants).toEqual([{ id: 2 }]);
    expect(get(viewLibrary)).toEqual([]);

    moderationEntries.set([withdrawEntry(block, 2)]);
    expect(get(viewQuests).map((q) => q.id)).toEqual(["a", "b", "c"]);
    moderationEntries.set([]);
  });
});
