// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import {
  EMAIL_CODE_ATTEMPTS,
  EMAIL_CODE_TTL_S,
  createMemoryRevocationStore,
  startEmailCode,
} from "@holons/core/auth";
import { EMAIL_CODE_TRIES_PER_DAY, redeemEmailCode } from "./email-code.js";

const SECRET = "test-secret-of-some-length-0123456789";
const NOW = 1_800_000_000;

function setup() {
  const store = createMemoryRevocationStore();
  const started = startEmailCode({
    email: "ann@example.org",
    secret: SECRET,
    now: NOW,
  });
  const wrong = started.code === "000000" ? "000001" : "000000";
  const ctx = { secret: SECRET, store, now: NOW + 5 };
  return { ...started, wrong, ctx };
}

describe("redeeming an email code", () => {
  it("the right code opens the ticket, once", async () => {
    const { ticket, code, ctx } = setup();
    expect(await redeemEmailCode(ticket, code, ctx)).toEqual({
      ok: true,
      email: "ann@example.org",
    });
    expect(await redeemEmailCode(ticket, code, ctx)).toEqual({
      ok: false,
      reason: "used",
    });
  });

  it("counts wrong guesses down, then is dead even for the right code", async () => {
    const { ticket, code, wrong, ctx } = setup();
    for (let left = EMAIL_CODE_ATTEMPTS - 1; left >= 1; left--)
      expect(await redeemEmailCode(ticket, wrong, ctx)).toEqual({
        ok: false,
        reason: "wrong",
        left,
      });
    expect(await redeemEmailCode(ticket, wrong, ctx)).toEqual({
      ok: false,
      reason: "locked",
    });
    expect(await redeemEmailCode(ticket, code, ctx)).toEqual({
      ok: false,
      reason: "locked",
    });
  });

  it("guesses raced in parallel cannot outrun the count", async () => {
    const { ticket, code, ctx } = setup();
    // Every code but the right one, far more than a ticket takes.
    const guesses = Array.from({ length: 200 }, (_, i) =>
      String(i).padStart(6, "0"),
    ).filter((g) => g !== code);
    const results = await Promise.all(
      guesses.map((g) => redeemEmailCode(ticket, g, ctx)),
    );
    expect(results.filter((r) => !r.ok && r.reason === "wrong").length).toBe(
      EMAIL_CODE_ATTEMPTS - 1,
    );
    expect(results.some((r) => r.ok)).toBe(false);
    expect(await redeemEmailCode(ticket, code, ctx)).toEqual({
      ok: false,
      reason: "locked",
    });
  });

  it("the right code on the last guess still opens", async () => {
    const { ticket, code, wrong, ctx } = setup();
    for (let i = 0; i < EMAIL_CODE_ATTEMPTS - 1; i++)
      await redeemEmailCode(ticket, wrong, ctx);
    expect((await redeemEmailCode(ticket, code, ctx)).ok).toBe(true);
  });

  it("a slip of the hand is not a guess", async () => {
    const { ticket, code, ctx } = setup();
    for (const slip of ["", "12345", "1234567", "abcdef", null, 123456])
      expect(await redeemEmailCode(ticket, slip, ctx)).toEqual({
        ok: false,
        reason: "wrong",
        left: EMAIL_CODE_ATTEMPTS,
      });
    expect((await redeemEmailCode(ticket, code, ctx)).ok).toBe(true);
  });

  it("refuses an expired ticket, another server's, and what is not a ticket", async () => {
    const { ticket, code, ctx } = setup();
    expect(
      await redeemEmailCode(ticket, code, {
        ...ctx,
        now: NOW + EMAIL_CODE_TTL_S,
      }),
    ).toEqual({ ok: false, reason: "expired" });
    expect(
      await redeemEmailCode(ticket, code, { ...ctx, secret: "another" }),
    ).toEqual({ ok: false, reason: "invalid" });
    expect(await redeemEmailCode("junk", code, ctx)).toEqual({
      ok: false,
      reason: "invalid",
    });
    // None of that spent a guess.
    expect((await redeemEmailCode(ticket, code, ctx)).ok).toBe(true);
  });

  it("one ticket's guesses do not lock another for the same address", async () => {
    const a = setup();
    const b = startEmailCode({
      email: "ann@example.org",
      secret: SECRET,
      now: NOW,
    });
    for (let i = 0; i < EMAIL_CODE_ATTEMPTS; i++)
      await redeemEmailCode(a.ticket, a.wrong, a.ctx);
    expect((await redeemEmailCode(b.ticket, b.code, a.ctx)).ok).toBe(true);
  });

  it("an address takes only so many tries a day, however many codes are sent", async () => {
    const store = createMemoryRevocationStore();
    const ctx = { secret: SECRET, store, now: NOW + 5 };
    const fresh = () =>
      startEmailCode({ email: "ann@example.org", secret: SECRET, now: NOW });
    let spent = 0;
    // A guesser asking for code after code, guessing each to death.
    while (spent < EMAIL_CODE_TRIES_PER_DAY) {
      const t = fresh();
      const wrong = t.code === "000000" ? "000001" : "000000";
      for (let i = 0; i < EMAIL_CODE_ATTEMPTS && spent < EMAIL_CODE_TRIES_PER_DAY; i++) {
        const r = await redeemEmailCode(t.ticket, wrong, ctx);
        expect(r.ok).toBe(false);
        spent++;
      }
    }
    // Now even the right code of a new ticket waits for tomorrow…
    const t = fresh();
    expect(await redeemEmailCode(t.ticket, t.code, ctx)).toEqual({
      ok: false,
      reason: "paused",
    });
    // …while another address is untouched, and tomorrow this one opens.
    const other = startEmailCode({ email: "bob@example.org", secret: SECRET, now: NOW });
    expect((await redeemEmailCode(other.ticket, other.code, ctx)).ok).toBe(true);
    const next = startEmailCode({ email: "ann@example.org", secret: SECRET, now: NOW + 86_400 });
    expect(
      (await redeemEmailCode(next.ticket, next.code, { ...ctx, now: NOW + 86_400 + 5 })).ok,
    ).toBe(true);
  });
});
