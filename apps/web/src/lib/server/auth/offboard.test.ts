// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import type { SignerControlClient } from "@holons/core/auth";
import type { RbacRole } from "@holons/core/org";
import { OffboardRefused, offboardSignerKey } from "./offboard";
import type { SessionIdentity } from "./session";

const ADMIN = "a".repeat(64);
const MEMBER = "b".repeat(64);
const GONE = "d".repeat(64);

function fakeSigner(callerKey: string) {
  const suspended: string[] = [];
  const signer = {
    signerPubkey: null,
    ensure: async () => ({ pubkey: callerKey, created: false }),
    suspendPubkey: async (k: string) => {
      suspended.push(k);
      return { ok: true, revoked: 2 };
    },
  } as unknown as SignerControlClient;
  return { signer, suspended };
}

const email: SessionIdentity = {
  kind: "custodial",
  provider: "email",
  subject: "ann@acme.coop",
  profile: { email: "ann@acme.coop" },
};
const keyed: SessionIdentity = {
  kind: "key",
  pubkey: ADMIN,
  provider: "nostr",
};
const joined = async () => new Set<string>([GONE, MEMBER]);
const seats = async () =>
  new Map<string, RbacRole>([
    [ADMIN, "admin"],
    [MEMBER, "member"],
  ]);

describe("shared-tier offboarding", () => {
  it("an admin suspends a key that no longer holds a seat", async () => {
    const { signer, suspended } = fakeSigner(ADMIN);
    const out = await offboardSignerKey({
      signer,
      identity: email,
      target: GONE.toUpperCase(),
      seats,
      joined,
    });
    expect(out).toEqual({ ok: true, revoked: 2 });
    expect(suspended).toEqual([GONE]);
  });

  it("refuses a still-seated key, a non-steward, a key session and a bad pubkey", async () => {
    const a = fakeSigner(ADMIN);
    await expect(
      offboardSignerKey({
        signer: a.signer,
        identity: email,
        target: MEMBER,
        seats,
      joined,
        joined,
      }),
    ).rejects.toMatchObject({ status: 409 });
    const m = fakeSigner(MEMBER);
    await expect(
      offboardSignerKey({
        signer: m.signer,
        identity: email,
        target: GONE,
        seats,
      joined,
        joined,
      }),
    ).rejects.toBeInstanceOf(OffboardRefused);
    await expect(
      offboardSignerKey({
        signer: a.signer,
        identity: keyed,
        target: GONE,
        seats,
      joined,
        joined,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      offboardSignerKey({
        signer: a.signer,
        identity: email,
        target: "nope",
        seats,
      joined,
        joined,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(a.suspended.length + m.suspended.length).toBe(0);
  });

  it("refuses a key that never joined the organization (a staged seat in the caller's own org)", async () => {
    const a = fakeSigner(ADMIN);
    await expect(
      offboardSignerKey({
        signer: a.signer,
        identity: email,
        target: "e".repeat(64),
        seats,
        joined,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(a.suspended).toEqual([]);
  });
});
