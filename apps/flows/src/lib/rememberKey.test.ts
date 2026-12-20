// SPDX-License-Identifier: AGPL-3.0-or-later
import { beforeEach, describe, expect, it as spec } from "vitest";
import {
  REMEMBER_KEY,
  forgetRememberedKey,
  keyBackedUp,
  noteKeyBackedUp,
  parseRememberedKey,
  nameRememberedKey,
  relabelRememberedKey,
  readRememberedKey,
  rememberKey,
  unlockRememberedKey,
} from "./rememberKey";

const SK = "1f".repeat(32);
const PK = "ab".repeat(32);

// A localStorage for the spec: the module reads the global, so give it one.
const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

describe("a remembered key", () => {
  beforeEach(() => mem.clear());

  spec(
    "seals under a PIN, opens only with it, and is forgotten on demand",
    () => {
      const rec = rememberKey(
        SK,
        "2468",
        { pubkey: PK.toUpperCase(), provider: "nostr", label: "npub1…" },
        { logn: 8, now: 5 },
      );
      expect(rec).toMatchObject({
        pubkey: PK,
        provider: "nostr",
        label: "npub1…",
        at: 5,
      });
      expect(rec.ncryptsec.startsWith("ncryptsec1")).toBe(true);
      expect(mem.get(REMEMBER_KEY)).toContain("ncryptsec1");
      expect(mem.get(REMEMBER_KEY)).not.toContain(SK);
      expect(readRememberedKey()).toEqual(rec);
      expect(unlockRememberedKey("2468")).toBe(SK);
      expect(unlockRememberedKey("0000")).toBeNull();
      forgetRememberedKey();
      expect(readRememberedKey()).toBeNull();
      expect(unlockRememberedKey("2468")).toBeNull();
    },
  );

  spec("a malformed note is dropped rather than trusted", () => {
    expect(parseRememberedKey(null)).toBeNull();
    expect(parseRememberedKey("{")).toBeNull();
    expect(
      parseRememberedKey(
        JSON.stringify({
          ncryptsec: "nsec1x",
          pubkey: PK,
          provider: "nostr",
          at: 1,
        }),
      ),
    ).toBeNull();
    expect(
      parseRememberedKey(
        JSON.stringify({
          ncryptsec: "ncryptsec1x",
          pubkey: "short",
          provider: "nostr",
          at: 1,
        }),
      ),
    ).toBeNull();
    expect(
      parseRememberedKey(
        JSON.stringify({
          ncryptsec: "ncryptsec1x",
          pubkey: PK,
          provider: "telegram",
          at: 1,
        }),
      ),
    ).toBeNull();
    expect(
      parseRememberedKey(
        JSON.stringify({
          ncryptsec: "ncryptsec1x",
          pubkey: PK,
          provider: "ethereum",
          at: "x",
        }),
      ),
    ).toBeNull();
    mem.set(REMEMBER_KEY, "garbage");
    expect(readRememberedKey()).toBeNull();
    expect(mem.has(REMEMBER_KEY)).toBe(false); // cleaned up
  });
});

describe("what is kept beside the sealed key", () => {
  beforeEach(() => mem.clear());

  spec("its label can change without touching the seal", () => {
    const rec = rememberKey(
      SK,
      "2468",
      { pubkey: PK, provider: "nostr", label: "npub1…" },
      { logn: 4 },
    );
    relabelRememberedKey(PK.toUpperCase(), " Ada ");
    expect(readRememberedKey()).toEqual({ ...rec, label: "Ada" });
    expect(unlockRememberedKey("2468")).toBe(SK);
    // Someone else's key, or no name: nothing changes.
    relabelRememberedKey("cd".repeat(32), "Bo");
    relabelRememberedKey(PK, "  ");
    expect(readRememberedKey()?.label).toBe("Ada");
  });

  spec("a key kept without a name takes the one its holder has, once", () => {
    // Brought in from a copy: sealed before anyone knew what they are called.
    rememberKey(SK, "2468", { pubkey: PK, provider: "nostr" }, { logn: 4 });
    nameRememberedKey("cd".repeat(32), "Bo");
    expect(readRememberedKey()?.label).toBeUndefined();
    nameRememberedKey(PK.toUpperCase(), "Ana");
    expect(readRememberedKey()?.label).toBe("Ana");
    // A name they chose here is not written over by one read later.
    nameRememberedKey(PK, "Someone else");
    expect(readRememberedKey()?.label).toBe("Ana");
    expect(unlockRememberedKey("2468")).toBe(SK);
  });

  spec("a key counts as backed up once it was copied out, per key", () => {
    expect(keyBackedUp(PK)).toBe(false);
    noteKeyBackedUp(PK.toUpperCase());
    expect(keyBackedUp(PK)).toBe(true);
    expect(keyBackedUp("cd".repeat(32))).toBe(false);
  });
});
