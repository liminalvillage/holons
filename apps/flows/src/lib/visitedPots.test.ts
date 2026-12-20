// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  VISITED_CAP,
  keepVisited,
  noteVisit,
  orderVisited,
  parseVisited,
  removeVisited,
  withNames,
  type VisitedPot,
} from "./visitedPots";

const ids = (list: { id: string }[]) => list.map((p) => p.id);

describe("parseVisited", () => {
  it("reads nothing from nothing, or from what is not a list", () => {
    expect(parseVisited(null)).toEqual([]);
    expect(parseVisited("")).toEqual([]);
    expect(parseVisited("not json")).toEqual([]);
    expect(parseVisited('{"id":"holon_a"}')).toEqual([]);
    expect(parseVisited("42")).toEqual([]);
  });

  it("drops bad rows and keeps the good ones, most recent first", () => {
    const raw = JSON.stringify([
      { id: "holon_a", name: "A", at: 10 },
      null,
      "holon_x",
      { name: "no id", at: 5 },
      { id: "   ", at: 5 },
      { id: 7, at: 5 },
      { id: "holon_b", name: "B", at: 30, kept: true },
      { id: "holon_c", at: "soon", kept: "yes", name: 9 },
    ]);
    expect(parseVisited(raw)).toEqual([
      { id: "holon_b", name: "B", at: 30, kept: true },
      { id: "holon_a", name: "A", at: 10 },
      { id: "holon_c", at: 0 },
    ]);
  });

  it("keeps a Pot listed twice once, with its latest opening and anything worth keeping", () => {
    const raw = JSON.stringify([
      { id: "holon_a", name: "Old", at: 10, kept: true },
      { id: "holon_a", at: 40 },
    ]);
    expect(parseVisited(raw)).toEqual([
      { id: "holon_a", name: "Old", at: 40, kept: true },
    ]);
  });

  it("does not take the id for a name", () => {
    expect(
      parseVisited(JSON.stringify([{ id: "holon_a", name: "holon_a", at: 1 }])),
    ).toEqual([{ id: "holon_a", at: 1 }]);
  });
});

describe("noteVisit", () => {
  it("adds a Pot to the front", () => {
    const one = noteVisit([], { id: "holon_a", name: "A" }, { now: 1 });
    const two = noteVisit(one, { id: "holon_b" }, { now: 2 });
    expect(two).toEqual([
      { id: "holon_b", at: 2 },
      { id: "holon_a", name: "A", at: 1 },
    ]);
  });

  it("moves a Pot opened again to the front, once, keeping its name and that it was kept", () => {
    const list: VisitedPot[] = [
      { id: "holon_b", at: 2 },
      { id: "holon_a", name: "A", at: 1, kept: true },
    ];
    expect(noteVisit(list, { id: "holon_a" }, { now: 3 })).toEqual([
      { id: "holon_a", name: "A", at: 3, kept: true },
      { id: "holon_b", at: 2 },
    ]);
    expect(
      noteVisit(list, { id: " holon_a ", name: "Renamed" }, { now: 3 })[0],
    ).toEqual({ id: "holon_a", name: "Renamed", at: 3, kept: true });
  });

  it("ignores an empty id", () => {
    const list: VisitedPot[] = [{ id: "holon_a", at: 1 }];
    expect(noteVisit(list, { id: "  " }, { now: 2 })).toBe(list);
  });

  it("drops the oldest past the cap — but never home, never a kept one", () => {
    let list: VisitedPot[] = [];
    list = noteVisit(list, { id: "home" }, { now: 1, home: "home", cap: 3 });
    list = noteVisit(list, { id: "kept" }, { now: 2, home: "home", cap: 3 });
    list = keepVisited(list, "kept", true, { home: "home", cap: 3 });
    list = noteVisit(list, { id: "c" }, { now: 3, home: "home", cap: 3 });
    list = noteVisit(list, { id: "d" }, { now: 4, home: "home", cap: 3 });
    expect(ids(list)).toEqual(["d", "kept", "home"]);
    list = noteVisit(list, { id: "e" }, { now: 5, home: "home", cap: 3 });
    expect(ids(list)).toEqual(["e", "kept", "home"]);
  });

  it("lets the list outgrow the cap when everything in it is kept", () => {
    let list: VisitedPot[] = [];
    for (const [i, id] of ["a", "b", "c"].entries()) {
      list = noteVisit(list, { id }, { now: i + 1, cap: 2 });
      list = keepVisited(list, id, true, { cap: 2 });
    }
    expect(ids(list)).toEqual(["c", "b", "a"]);
    // The one just opened stays, whatever the cap; the next one opened replaces it.
    list = noteVisit(list, { id: "d" }, { now: 8, cap: 2 });
    expect(ids(list)).toEqual(["d", "c", "b", "a"]);
    list = noteVisit(list, { id: "e" }, { now: 9, cap: 2 });
    expect(ids(list)).toEqual(["e", "c", "b", "a"]);
  });

  it("remembers thirty by default", () => {
    let list: VisitedPot[] = [];
    for (let i = 0; i < VISITED_CAP + 5; i++)
      list = noteVisit(list, { id: `holon_${i}` }, { now: i + 1 });
    expect(list).toHaveLength(VISITED_CAP);
    expect(list[0].id).toBe(`holon_${VISITED_CAP + 4}`);
    expect(list.at(-1)!.id).toBe("holon_5");
  });
});

describe("withNames", () => {
  const list: VisitedPot[] = [
    { id: "holon_a", name: "A", at: 2 },
    { id: "holon_b", at: 1 },
  ];

  it("takes a name learnt since, for Pots already listed only", () => {
    expect(
      withNames(list, { holon_b: "B", holon_c: "C", holon_a: "A2" }),
    ).toEqual([
      { id: "holon_a", name: "A2", at: 2 },
      { id: "holon_b", name: "B", at: 1 },
    ]);
  });

  it("gives the same list back when nothing changed, and never unnames", () => {
    expect(withNames(list, { holon_a: "A" })).toBe(list);
    expect(withNames(list, { holon_a: "", holon_b: "holon_b" })).toBe(list);
    expect(withNames(list, {})).toBe(list);
  });
});

describe("keepVisited / removeVisited", () => {
  const list: VisitedPot[] = [
    { id: "holon_b", at: 2 },
    { id: "holon_a", name: "A", at: 1 },
  ];

  it("keeps and lets go", () => {
    const kept = keepVisited(list, "holon_a", true);
    expect(kept[1]).toEqual({ id: "holon_a", name: "A", at: 1, kept: true });
    expect(keepVisited(kept, "holon_a", true)).toBe(kept);
    expect(keepVisited(kept, "holon_a", false)).toEqual(list);
    expect(keepVisited(list, "holon_zzz", true)).toBe(list);
  });

  it("letting go of one over the cap drops it if it is the oldest", () => {
    const full: VisitedPot[] = [
      { id: "c", at: 3 },
      { id: "b", at: 2 },
      { id: "a", at: 1, kept: true },
    ];
    expect(ids(keepVisited(full, "a", false, { cap: 2 }))).toEqual(["c", "b"]);
  });

  it("removes a Pot, but never home", () => {
    expect(ids(removeVisited(list, "holon_b", "holon_a"))).toEqual(["holon_a"]);
    expect(removeVisited(list, "holon_a", "holon_a")).toBe(list);
    expect(removeVisited(list, "holon_zzz")).toBe(list);
  });
});

describe("orderVisited", () => {
  it("lists home first, then the kept, then the rest, each most recent first", () => {
    const list: VisitedPot[] = [
      { id: "recent", at: 9 },
      { id: "kept-old", at: 1, kept: true },
      { id: "home", at: 2 },
      { id: "kept-new", at: 5, kept: true },
      { id: "older", at: 3 },
    ];
    const rows = orderVisited(list, "home");
    expect(ids(rows)).toEqual([
      "home",
      "kept-new",
      "kept-old",
      "recent",
      "older",
    ]);
    expect(rows.map((r) => r.home)).toEqual([true, false, false, false, false]);
  });

  it("lists home even when it was never recorded, and no home when there is none", () => {
    expect(orderVisited([{ id: "a", at: 1 }], "home")).toEqual([
      { id: "home", at: 0, home: true },
      { id: "a", at: 1, home: false },
    ]);
    expect(orderVisited([{ id: "a", at: 1 }])).toEqual([
      { id: "a", at: 1, home: false },
    ]);
  });
});
