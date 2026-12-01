// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";

const hsStore = writable<unknown>(null);
const home = writable<string | null>(null);
vi.mock("./holosphere", () => ({ holosphereStore: hsStore }));
vi.mock("./homeHolonId", () => ({ homeHolonId: home }));
vi.mock("./nostr", () => ({
  nostrPublicKey: writable<string | null>("ABCDEF"),
}));
vi.mock("./telegram", () => ({
  telegramUser: writable<{ id: number } | null>(null),
}));

const {
  moderateMap,
  moderate,
  isMe,
  isMine,
  moderation,
  block,
  unblock,
  report,
  blockedList,
} = await import("./moderation");
const { moderationView, EMPTY_MODERATION } =
  await import("@holons/core/moderation");

/** An in-memory stand-in for the holosphere surface the store writes through. */
function fakeHs() {
  const data = new Map<string, Map<string, unknown>>();
  const lens = (h: string, l: string) => {
    const k = `${h}/${l}`;
    if (!data.has(k)) data.set(k, new Map());
    return data.get(k)!;
  };
  return {
    data,
    async getAll(h: string, l: string) {
      return [...lens(h, l).values()];
    },
    async put(h: string, l: string, v: { id: string }) {
      lens(h, l).set(v.id, v);
      return true;
    },
  };
}

describe("moderateMap", () => {
  const view = moderationView([
    { id: "person:42", kind: "person", person: "42", at: 1 },
  ]);

  it("returns the same map when nothing is blocked or hidden", () => {
    const map = { a: { id: "a", initiator: { id: 42 } } };
    expect(moderateMap(map, EMPTY_MODERATION, "h", "quests")).toBe(map);
  });

  it("drops cards by blocked people and strips their faces, keeping untouched records", () => {
    const keep = { id: "b", initiator: { id: 7 } };
    type Card = {
      id: string;
      initiator: { id: number };
      participants?: { id: number }[];
    };
    const map: Record<string, Card> = {
      a: { id: "a", initiator: { id: 42 } },
      b: keep,
      c: {
        id: "c",
        initiator: { id: 7 },
        participants: [{ id: 42 }, { id: 8 }],
      },
    };
    const out = moderateMap(map, view, "h", "quests");
    expect(Object.keys(out)).toEqual(["b", "c"]);
    expect(out.b).toBe(keep);
    expect(out.c.participants).toEqual([{ id: 8 }]);
  });

  it("addresses a record without an id by its key (hidden cards)", () => {
    const hidden = moderationView([
      {
        id: "item:h:library:Drill",
        kind: "item",
        holon: "h",
        lens: "library",
        key: "Drill",
        at: 1,
      },
    ]);
    const out = moderateMap(
      { Drill: { createdBy: 7 }, Saw: { createdBy: 7 } },
      hidden,
      "h",
      "library",
    );
    expect(Object.keys(out)).toEqual(["Saw"]);
  });

  it("moderate filters arrays the same way", () => {
    expect(
      moderate(
        [
          { id: "x", author: "42" },
          { id: "y", author: "1" },
        ],
        view,
        "h",
        "taskchat",
      ),
    ).toEqual([{ id: "y", author: "1" }]);
  });
});

describe("me and mine", () => {
  it("knows the signed-in key (normalised) and what it wrote", () => {
    expect(isMe("abcdef")).toBe(true);
    expect(isMe("someone")).toBe(false);
    expect(isMine({ initiator: { id: "ABCDEF" } })).toBe(true);
    expect(isMine({ initiator: { id: "x" } })).toBe(false);
  });
});

describe("block, unblock, report", () => {
  beforeEach(() => {
    try {
      localStorage.clear();
    } catch {
      /* no storage in this environment */
    }
  });

  it("applies at once, writes to the person’s own holon, and unblocks", async () => {
    const hs = fakeHs();
    hsStore.set(hs);
    home.set("me1");
    const off = moderation.subscribe(() => {});
    await block("42", { name: "Spammer" });
    expect(get(moderation).blocked.has("42")).toBe(true);
    expect(get(blockedList).map((b) => b.name)).toEqual(["Spammer"]);
    expect(hs.data.get("me1/moderation")?.get("person:42")).toMatchObject({
      kind: "person",
      person: "42",
    });

    await unblock("42");
    expect(get(moderation).blocked.has("42")).toBe(false);
    expect(get(blockedList)).toEqual([]);
    off();
  });

  it("a report lands in the content’s holon and hides the card for the reporter", async () => {
    const hs = fakeHs();
    hsStore.set(hs);
    home.set("me2");
    const off = moderation.subscribe(() => {});
    await report(
      {
        target: { holon: "h9", lens: "quests", key: "q1" },
        reason: "spam",
        note: "ads",
        title: "Buy now",
      },
      "Me",
    );
    expect([...(hs.data.get("h9/reports")?.values() ?? [])]).toMatchObject([
      {
        holon: "h9",
        lens: "quests",
        key: "q1",
        reason: "spam",
        note: "ads",
        reporter: "me2",
        status: "open",
      },
    ]);
    expect(get(moderation).hidden.has("h9:quests:q1")).toBe(true);
    off();
  });
});
