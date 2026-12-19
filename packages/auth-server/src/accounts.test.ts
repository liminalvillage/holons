// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import {
  provenByEmailCode,
  provenByOidc,
  provenByTelegram,
  withProvenEmail,
  type AdoptedKey,
} from "@holons/core/auth";
import { fakeSigner } from "./test-signer.js";
import {
  addSignIn,
  enterAccount,
  issuerName,
  provenOfSession,
  signInView,
} from "./accounts.js";

const GOOGLE = "https://accounts.google.com";
const MS =
  "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0";

const google = (email: string, claims: Record<string, unknown> = {}) =>
  provenByOidc(
    { subject: `${GOOGLE}|g-123`, issuer: GOOGLE, email },
    { email, email_verified: true, ...claims },
  );
const microsoft = (email: string) =>
  provenByOidc(
    { subject: `${MS}|oid-9`, issuer: MS, email },
    { email, email_verified: true },
  );
const brought = (pubkey: string, sealed = "good"): AdoptedKey => ({
  pubkey,
  sealed,
});

describe("entering an account", () => {
  it("a first email sign-in opens an account; the next one enters the same", async () => {
    const { signer } = fakeSigner();
    const first = await enterAccount(signer, provenByEmailCode("ann@example.org"));
    if (!first.ok) throw new Error(first.reason);
    expect(first).toMatchObject({ created: true, joined: false });
    const again = await enterAccount(signer, provenByEmailCode("Ann@Example.org"));
    expect(again).toEqual({ ...first, created: false });
  });

  it("email first, Google later: the same account, and Google becomes a way in", async () => {
    const { signer, signIns } = fakeSigner();
    const byEmail = await enterAccount(signer, provenByEmailCode("ann@gmail.com"));
    const byGoogle = await enterAccount(signer, google("ann@gmail.com"));
    if (!byEmail.ok || !byGoogle.ok) throw new Error("refused");
    expect(byGoogle).toMatchObject({
      account: byEmail.account,
      pubkey: byEmail.pubkey,
      created: false,
      joined: true,
    });
    expect(signIns.get(`oidc:${GOOGLE}|g-123`)?.account).toBe(byEmail.account);
    // From now on Google enters directly.
    expect(await enterAccount(signer, google("ann@gmail.com"))).toMatchObject({
      account: byEmail.account,
      joined: false,
    });
  });

  it("an address proved in an old session joins nothing: it is proved again", async () => {
    const { signer, signIns } = fakeSigner();
    const byEmail = await enterAccount(signer, provenByEmailCode("ann@gmail.com"));
    if (!byEmail.ok) throw new Error("refused");
    // A Google session weeks old, made before the account (or kept after
    // its Google sign-in was removed): its proof is too old to join by.
    expect(
      await enterAccount(signer, google("ann@gmail.com"), { fresh: false }),
    ).toEqual({ ok: false, reason: "needs-email" });
    expect(signIns.has(`oidc:${GOOGLE}|g-123`)).toBe(false);
    // Signed in just now, it joins; and once linked, an old session enters.
    expect(
      await enterAccount(signer, google("ann@gmail.com"), { fresh: true }),
    ).toMatchObject({ account: byEmail.account, joined: true });
    expect(
      await enterAccount(signer, google("ann@gmail.com"), { fresh: false }),
    ).toMatchObject({ account: byEmail.account, joined: false });
  });

  it("Google first, email later: the same account", async () => {
    const { signer } = fakeSigner();
    const byGoogle = await enterAccount(signer, google("ann@gmail.com"));
    const byEmail = await enterAccount(signer, provenByEmailCode("ann@gmail.com"));
    if (!byGoogle.ok || !byEmail.ok) throw new Error("refused");
    expect(byGoogle.created).toBe(true);
    expect(byEmail).toMatchObject({
      account: byGoogle.account,
      pubkey: byGoogle.pubkey,
      created: false,
    });
  });

  it("a Microsoft token with someone else's address never reaches their account", async () => {
    const { signer, calls } = fakeSigner();
    const victim = await enterAccount(signer, provenByEmailCode("ceo@victim.org"));
    if (!victim.ok) throw new Error(victim.reason);
    calls.length = 0;
    const attack = microsoft("ceo@victim.org");
    expect(await enterAccount(signer, attack)).toEqual({
      ok: false,
      reason: "needs-email",
    });
    expect(calls).toEqual([]); // nothing written
    // Proving an address of their own gives them their own account.
    const own = await enterAccount(
      signer,
      withProvenEmail(attack, "mallory@evil.example"),
    );
    if (!own.ok) throw new Error(own.reason);
    expect(own.account).not.toBe(victim.account);
    expect(own.pubkey).not.toBe(victim.pubkey);
    // …and the rightful owner, proving theirs by code, joins their account.
    const { signer: s2 } = fakeSigner();
    const mine = await enterAccount(s2, provenByEmailCode("ceo@victim.org"));
    const viaMs = await enterAccount(
      s2,
      withProvenEmail(microsoft("ceo@victim.org"), "ceo@victim.org"),
    );
    expect(viaMs).toMatchObject({
      ok: true,
      account: (mine as { account: string }).account,
      joined: true,
    });
  });

  it("a Google address Google does not run proves itself first", async () => {
    const { signer } = fakeSigner();
    await enterAccount(signer, provenByEmailCode("ann@yahoo.com"));
    expect(await enterAccount(signer, google("ann@yahoo.com"))).toEqual({
      ok: false,
      reason: "needs-email",
    });
  });

  it("Telegram opens its own account and joins nothing by itself", async () => {
    const { signer } = fakeSigner();
    const byEmail = await enterAccount(signer, provenByEmailCode("ann@example.org"));
    const byTelegram = await enterAccount(signer, provenByTelegram(4242));
    if (!byEmail.ok || !byTelegram.ok) throw new Error("refused");
    expect(byTelegram.created).toBe(true);
    expect(byTelegram.account).not.toBe(byEmail.account);
  });

  it("a suspended account is refused", async () => {
    const { signer, accounts } = fakeSigner();
    const a = await enterAccount(signer, provenByEmailCode("ann@gmail.com"));
    if (!a.ok) throw new Error(a.reason);
    accounts.get(a.account)!.status = "suspended";
    expect(await enterAccount(signer, provenByEmailCode("ann@gmail.com"))).toEqual({
      ok: false,
      reason: "suspended",
    });
    // Nor does a vouched address join one.
    expect(await enterAccount(signer, google("ann@gmail.com"))).toEqual({
      ok: false,
      reason: "suspended",
    });
  });
});

describe("bringing a key", () => {
  const KEY = "ab".repeat(32);

  it("a new account takes the key the person brings", async () => {
    const { signer } = fakeSigner();
    expect(
      await enterAccount(signer, provenByEmailCode("ann@example.org"), {
        key: brought(KEY),
      }),
    ).toMatchObject({ ok: true, pubkey: KEY, created: true });
    // Bringing the same key again is entering.
    expect(
      await enterAccount(signer, provenByEmailCode("ann@example.org"), {
        key: brought(KEY),
      }),
    ).toMatchObject({ ok: true, pubkey: KEY, created: false });
  });

  it("an account that exists keeps its key: another one is refused, and says whose it is", async () => {
    const { signer } = fakeSigner();
    const a = await enterAccount(signer, provenByEmailCode("ann@example.org"));
    if (!a.ok) throw new Error(a.reason);
    expect(
      await enterAccount(signer, provenByEmailCode("ann@example.org"), {
        key: brought(KEY),
      }),
    ).toEqual({ ok: false, reason: "exists", pubkey: a.pubkey });
  });

  it("a vouched address does not join someone who brought another key — and links nothing", async () => {
    const { signer, signIns } = fakeSigner();
    const a = await enterAccount(signer, provenByEmailCode("ann@gmail.com"));
    if (!a.ok) throw new Error(a.reason);
    expect(
      await enterAccount(signer, google("ann@gmail.com"), { key: brought(KEY) }),
    ).toEqual({ ok: false, reason: "exists", pubkey: a.pubkey });
    expect(signIns.has(`oidc:${GOOGLE}|g-123`)).toBe(false);
  });

  it("passes on the signer's refusals", async () => {
    const { signer } = fakeSigner();
    expect(
      await enterAccount(signer, provenByEmailCode("ann@example.org"), {
        key: brought(KEY, "garbage"),
      }),
    ).toEqual({ ok: false, reason: "bad-key" });
    await enterAccount(signer, provenByEmailCode("ann@example.org"), {
      key: brought(KEY),
    });
    expect(
      await enterAccount(signer, provenByEmailCode("bob@example.org"), {
        key: brought(KEY),
      }),
    ).toEqual({ ok: false, reason: "key-taken" });
  });
});

describe("adding a way in", () => {
  it("links a free sign-in, knows its own, never takes another account's", async () => {
    const { signer, signIns } = fakeSigner();
    const ann = await enterAccount(signer, provenByEmailCode("ann@example.org"));
    const bob = await enterAccount(signer, provenByTelegram(7));
    if (!ann.ok || !bob.ok) throw new Error("refused");
    expect(await addSignIn(signer, ann.account, "telegram:4242")).toEqual({
      ok: true,
      already: false,
    });
    expect(signIns.get("telegram:4242")?.account).toBe(ann.account);
    expect(await addSignIn(signer, ann.account, "telegram:4242")).toEqual({
      ok: true,
      already: true,
    });
    expect(await addSignIn(signer, ann.account, "telegram:7")).toEqual({
      ok: false,
      reason: "taken",
    });
    expect(signIns.get("telegram:7")?.account).toBe(bob.account);
  });
});

describe("what a session proves", () => {
  const profile = { name: "Ann" };

  it("an email session proves its address; a Telegram one its id", () => {
    expect(
      provenOfSession({
        kind: "custodial",
        provider: "email",
        subject: "ann@example.org",
        profile,
      }),
    ).toEqual(provenByEmailCode("ann@example.org"));
    expect(
      provenOfSession({
        kind: "telegram",
        profile: { id: "4242", first_name: "Ann" },
      } as never),
    ).toEqual(provenByTelegram(4242));
  });

  it("an OIDC session joins only through the address it was minted with as proved", () => {
    const base = {
      kind: "custodial" as const,
      provider: "oidc" as const,
      subject: `${MS}|oid-9`,
      // What Microsoft reports is not proof, whatever it says.
      profile: { name: "Ann", email: "ceo@victim.org" },
    };
    expect(provenOfSession(base)).toEqual({
      signIn: `oidc:${MS}|oid-9`,
      needsEmail: true,
    });
    expect(provenOfSession({ ...base, vouchedEmail: "ann@example.org" })).toEqual({
      signIn: `oidc:${MS}|oid-9`,
      vouchedEmail: "ann@example.org",
      needsEmail: false,
    });
  });

  it("a chat session proves its account, like Telegram: no address", () => {
    expect(
      provenOfSession({
        kind: "custodial",
        provider: "whatsapp",
        subject: "555@lid",
        profile: {},
      }),
    ).toEqual({ signIn: "whatsapp:555@lid", needsEmail: false });
    expect(signInView({ signIn: "whatsapp:555@lid", linkedAt: 1 }).label).toBe(
      "WhatsApp",
    );
  });

  it("a session by key proves no sign-in", () => {
    expect(
      provenOfSession({
        kind: "key",
        pubkey: "ab".repeat(32),
        provider: "nostr",
      } as never),
    ).toBeNull();
  });
});

describe("how sign-ins are shown", () => {
  it("names the provider, never the provider's id of the person", () => {
    expect(signInView({ signIn: "email:ann@example.org", linkedAt: 1 })).toEqual({
      signIn: "email:ann@example.org",
      kind: "email",
      label: "ann@example.org",
      linkedAt: 1,
    });
    expect(signInView({ signIn: "telegram:4242", linkedAt: 2 }).label).toBe("Telegram");
    const g = signInView({ signIn: `oidc:${GOOGLE}|g-123`, linkedAt: 3 });
    expect(g).toMatchObject({ kind: "oidc", label: "Google", issuer: GOOGLE });
    expect(g.label).not.toContain("g-123");
    expect(signInView({ signIn: `oidc:${MS}|oid-9`, linkedAt: 4 }).label).toBe("Microsoft");
    expect(issuerName("https://id.example.org/realms/x")).toBe("id.example.org");
    expect(issuerName("not a url")).toBe("not a url");
  });
});
