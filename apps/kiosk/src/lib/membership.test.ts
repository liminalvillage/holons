// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, unknown>();
const puts: { holon: string; lens: string; data: any }[] = [];
let standing: "accepted" | "held" | "open" = "accepted";
let pubkey = "aa";
let acceptanceCalls = 0;
let acceptanceFails = false;
/** Links published by kind-31926 providers, as the directory lens holds them. */
const links: unknown[] = [];

vi.mock("./holosphere", () => ({
  getHolosphere: vi.fn(async () => ({
    currentPubkey: pubkey,
    get: async (holon: string, lens: string, key: string) =>
      store.get(`${holon}/${lens}/${key}`) ?? null,
    getAllGlobal: async () => links,
  })),
  getWriter: vi.fn(async (holon: string) => ({
    put: async (lens: string, data: any) => {
      puts.push({ holon, lens, data });
      return true;
    },
    canWrite: async () => true,
  })),
}));

vi.mock("@holons/core/holosphere", async (orig) => ({
  ...(await orig<typeof import("@holons/core/holosphere")>()),
  writeAcceptance: vi.fn(async () => {
    acceptanceCalls += 1;
    if (acceptanceFails) throw new Error("offline");
    return {
      status: standing,
      role: null,
      anchor: null,
      source: null,
    };
  }),
}));

import {
  acceptedIn,
  addMember,
  appreciateOnly,
  forgetStanding,
  joinOnly,
  toggleAppreciate,
  toggleJoin,
} from "./membership";

beforeEach(() => {
  store.clear();
  links.length = 0;
  puts.length = 0;
  standing = "accepted";
  pubkey = "aa";
  acceptanceCalls = 0;
  acceptanceFails = false;
  forgetStanding();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}")),
  );
});

describe("signed in with a key of one's own, on a card that lists the Telegram id", () => {
  const KEY = "b".repeat(64);
  const PROVIDER = "f".repeat(64);
  const me = { id: KEY, first_name: "Ada" };
  const cardIs = (card: object) => {
    store.set("P/quests/q1", { id: "q1", ...card });
    store.set("P/settings/P", { id: "P", identityProviders: [PROVIDER] });
    links.push({
      provider: PROVIDER,
      identifier: "telegram:42",
      pubkeys: [KEY],
      createdAt: 1,
      eventId: "e",
    });
  };
  const ref = { holon: "P", key: "q1" };

  it("leaves instead of joining a second time", async () => {
    cardIs({ participants: [{ id: 42 }, { id: 9 }] });
    expect(await toggleJoin("H", "q1", me, ref)).toBe(true);
    expect(puts[0].data.participants).toEqual([{ id: 9 }]);
  });

  it("is already in, and already appreciates", async () => {
    cardIs({ participants: [{ id: 42 }] });
    expect(await joinOnly("H", "q1", me, ref)).toBe("already");
    expect(await addMember("H", "q1", me, ref)).toBe("already");
    cardIs({ appreciation: [{ id: 42 }] });
    expect(await appreciateOnly("H", "q1", me, ref)).toBe("already");
    expect(puts).toHaveLength(0);
  });

  it("takes part or appreciates, never both", async () => {
    cardIs({ participants: [{ id: 42 }], appreciation: [] });
    expect(await toggleAppreciate("H", "q1", me, ref)).toBe(true);
    expect(puts[0].data.participants).toEqual([]);
    expect(puts[0].data.appreciation).toEqual([{ id: KEY, first_name: "Ada" }]);
  });
});

describe("toggleJoin (#316 stopgap)", () => {
  const user = { id: 42, first_name: "Ada" };

  it("refuses to take a held key off a source holon's card", async () => {
    store.set("P/quests/q1", { id: "q1", participants: [{ id: 42 }] });
    standing = "held";
    expect(await toggleJoin("H", "q1", user, { holon: "P", key: "q1" })).toBe(
      "held-leave",
    );
    expect(puts).toHaveLength(0);
  });

  it("leaves normally when the key is accepted", async () => {
    store.set("P/quests/q1", { id: "q1", participants: [{ id: 42 }] });
    expect(await toggleJoin("H", "q1", user, { holon: "P", key: "q1" })).toBe(
      true,
    );
    expect(puts[0].holon).toBe("P");
    expect(puts[0].data.participants ?? []).toHaveLength(0);
  });

  it("refuses a held key's join too — it could never be undone", async () => {
    store.set("P/quests/q1", { id: "q1", participants: [] });
    standing = "held";
    expect(await toggleJoin("H", "q1", user, { holon: "P", key: "q1" })).toBe(
      "held-join",
    );
    expect(await joinOnly("H", "q1", user, { holon: "P", key: "q1" })).toBe(
      "held",
    );
    expect(puts).toHaveLength(0);
  });

  it("joins normally when the key is accepted", async () => {
    store.set("P/quests/q1", { id: "q1", participants: [] });
    expect(await toggleJoin("H", "q1", user, { holon: "P", key: "q1" })).toBe(
      true,
    );
    expect(puts).toHaveLength(1);
  });
});

describe("acceptedIn cache", () => {
  it("is keyed by signer: the next person on a shared kiosk asks afresh", async () => {
    standing = "held";
    expect(await acceptedIn("P")).toBe(false);
    pubkey = "bb";
    standing = "accepted";
    expect(await acceptedIn("P")).toBe(true);
    expect(acceptanceCalls).toBe(2);
    // Same signer and holon within the TTL: answered from the cache.
    expect(await acceptedIn("P")).toBe(true);
    expect(acceptanceCalls).toBe(2);
  });

  it("does not keep an offline/error answer", async () => {
    acceptanceFails = true;
    expect(await acceptedIn("P")).toBe(true); // unknown → let the write decide
    acceptanceFails = false;
    standing = "held";
    expect(await acceptedIn("P")).toBe(false);
    expect(acceptanceCalls).toBe(2);
  });
});
