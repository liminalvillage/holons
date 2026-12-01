// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it as spec, vi } from "vitest";

// The holon's join requests and genes, as a relay would stream them: each
// watcher keeps its callback here so the spec can say what arrives.
const feeds = vi.hoisted(() => ({
  requests: null as null | ((r: unknown[]) => void),
  genes: null as null | ((g: unknown[]) => void),
  stopped: 0,
  // What the relay holds for `joinStanding`, per hub: a pending request,
  // or an answer to one ("linked" / "declined"); nothing: never asked.
  pending: {} as Record<string, unknown>,
  answered: {} as Record<string, { status: string; at: number }>,
  declined: [] as unknown[],
  secret: null as null | string,
}));
vi.mock("./sessionKey", async (orig) => ({
  ...(await orig<typeof import("./sessionKey")>()),
  getSessionSecret: () => feeds.secret,
}));
vi.mock("./holosphere", () => ({ getHolosphere: async () => ({}) }));
vi.mock("@holons/core/holons", async (orig) => ({
  ...(await orig<typeof import("@holons/core/holons")>()),
  watchJoinRequests: (
    _hs: unknown,
    _hub: string,
    cb: (r: unknown[]) => void,
  ) => {
    feeds.requests = cb;
    return () => void feeds.stopped++;
  },
  joinStanding: async (_hs: unknown, hub: string) =>
    feeds.pending[hub]
      ? { status: "pending", request: feeds.pending[hub] }
      : feeds.answered[hub]
        ? {
            status: feeds.answered[hub].status,
            request: { at: feeds.answered[hub].at },
          }
        : { status: "none" },
  declineJoin: async (...args: unknown[]) => void feeds.declined.push(args),
  applyToHolon: async () => ({}),
}));
vi.mock("@holons/core/dna", async (orig) => ({
  ...(await orig<typeof import("@holons/core/dna")>()),
  subscribeGenes: (_hs: unknown, _hub: string, cb: (g: unknown[]) => void) => {
    feeds.genes = cb;
    return () => void feeds.stopped++;
  },
  readGenes: async () => [],
}));

import { dnaHash, normalizeGene } from "@holons/core/dna";
import { schnorr } from "@noble/curves/secp256k1";
import { bytesToHex } from "@noble/hashes/utils";
import { applyFor, askedFor, decline, watchRequests } from "./hubmembers";
import { sessionKeyPub } from "./sessionKey";

describe("declining a join request", () => {
  spec("is the holon's answer, written through core", async () => {
    sessionKeyPub.set("a".repeat(64));
    const request = { pubkey: "b".repeat(64), eventId: "e".repeat(64), at: 7 };
    await decline("holon_aaaaaaaaaaaaaaaa", request);
    expect(feeds.declined.at(-1)).toEqual([
      {},
      "holon_aaaaaaaaaaaaaaaa",
      request,
      { by: "a".repeat(64) },
    ]);
  });
});

describe("join requests an admin sees", () => {
  spec("carry their readiness against the DNA as it is now", async () => {
    const gene = normalizeGene({
      id: "values",
      kind: "values",
      title: "Values",
      blurb: "What we hold to.",
      order: 0,
      ack: "agree",
      alleles: [{ id: "care", title: "Care" }],
      lang: "en",
      updated: "2026-11-01T00:00:00.000Z",
    })!;
    const hash = dnaHash([gene])!;
    const seen: Array<Array<{ pubkey: string; readiness: string }>> = [];
    const stop = watchRequests("-1003864542239", (r) => seen.push(r));
    await vi.waitFor(() => expect(feeds.requests && feeds.genes).toBeTruthy());

    const req = (pubkey: string, dna?: string) => ({
      pubkey,
      reason: "",
      at: 1,
      eventId: pubkey,
      ...(dna ? { dna } : {}),
    });
    feeds.requests!([
      req("a".repeat(64), hash),
      req("b".repeat(64), "f".repeat(64)),
      req("c".repeat(64)),
    ]);
    // Before the genes are read, nothing is guessed.
    expect(seen.at(-1)!.map((r) => r.readiness)).toEqual([
      "unknown",
      "unknown",
      "unknown",
    ]);

    feeds.genes!([gene]);
    expect(seen.at(-1)!.map((r) => r.readiness)).toEqual([
      "acknowledged",
      "outdated",
      "missing",
    ]);

    // A holon with nothing to agree to asks nothing.
    feeds.genes!([]);
    expect(seen.at(-1)!.map((r) => r.readiness)).toEqual([
      "none-required",
      "none-required",
      "none-required",
    ]);

    stop();
    expect(feeds.stopped).toBe(2);
  });
});

describe("the applicant's own ask", () => {
  const sk = schnorr.utils.randomPrivateKey();
  const pub = bytesToHex(schnorr.getPublicKey(sk));
  const login = () => {
    feeds.secret = bytesToHex(sk);
    sessionKeyPub.set(pub);
  };

  spec("a screen nobody is logged into asked nothing", async () => {
    sessionKeyPub.set(null);
    expect(await askedFor("holon_aaaaaaaaaaaaaaaa")).toEqual({
      status: "none",
    });
  });

  spec("the relay's request wins over a missing mark", async () => {
    login();
    const hub = "holon_bbbbbbbbbbbbbbbb";
    feeds.pending[hub] = {
      pubkey: pub,
      at: 1,
      reason: "Kamala",
      eventId: "e".repeat(64),
      holon: hub,
    };
    // No DNA to agree to (readGenes stubbed empty): nothing required.
    expect(await askedFor(hub)).toMatchObject({
      status: "pending",
      request: {
        eventId: "e".repeat(64),
        reason: "Kamala",
        readiness: "none-required",
      },
    });
  });

  spec("a key that never asked has no ask", async () => {
    login();
    expect(await askedFor("holon_cccccccccccccccc")).toEqual({
      status: "none",
    });
  });

  spec("the holon's answer is read back: declined, linked", async () => {
    login();
    feeds.answered["holon_eeeeeeeeeeeeeeee"] = { status: "declined", at: 5 };
    expect(await askedFor("holon_eeeeeeeeeeeeeeee")).toEqual({
      status: "declined",
    });
    feeds.answered["holon_ffffffffffffffff"] = { status: "linked", at: 5 };
    expect(await askedFor("holon_ffffffffffffffff")).toEqual({
      status: "linked",
    });
  });

  spec("an ask just sent stands over the answer to an older one", async () => {
    login();
    const hub = "holon_gggggggggggggggg";
    feeds.answered[hub] = { status: "declined", at: 5 };
    await applyFor(hub, null, "Kamala");
    expect(await askedFor(hub)).toMatchObject({
      status: "pending",
      request: { eventId: "" },
    });
  });

  spec(
    "a fresh mark bridges the echo; an old mark alone is nothing",
    async () => {
      login();
      const hub = "holon_dddddddddddddddd";
      await applyFor(hub, null, "Kamala");
      expect(await askedFor(hub)).toMatchObject({
        status: "pending",
        request: { pubkey: pub, eventId: "", readiness: "none-required" },
      });
      expect(await askedFor(hub, Date.now() + 3 * 60 * 1000)).toEqual({
        status: "none",
      });
    },
  );
});
