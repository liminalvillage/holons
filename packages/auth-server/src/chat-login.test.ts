// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import {
  CHAT_LOGIN_LENS,
  chatLinkSecret,
  chatLoginSealKey,
  chatMemberSubject,
  confirmChatLogin,
  createMemoryRevocationStore,
  custodyFromEnv,
  parseChatLoginCommand,
} from "@holons/core/auth";
import { LINK_CODES_NAMESPACE } from "@holons/core/sandbox";
import { chatSignInStatus, startChatSignIn } from "./chat-login.js";
import { buildAuthContext, publicConfigOf } from "./context.js";
import { buildSessionResponse } from "./session-response.js";

const SECRET = "derivation-secret-for-tests";
const web = { issuer: "holons", audience: "holons-web" };
const base = {
  AUTH_JWT_SECRET: "a".repeat(48),
  NOSTR_DERIVATION_SECRET: SECRET,
  WHATSAPP_LOGIN_NUMBER: "+39 333 000 1111",
  SIGNAL_LOGIN_NUMBER: "+39 333 000 2222",
};
const build = (env: Record<string, string | undefined> = base) =>
  buildAuthContext(env, { realm: web, store: createMemoryRevocationStore() });

/** The bot: what a WhatsApp/Signal bot of the same deployment writes. */
const botCustody = custodyFromEnv({ NOSTR_DERIVATION_SECRET: SECRET })!;
async function botConfirms(
  relay: Map<string, unknown>,
  text: string,
  grant: { provider: "whatsapp" | "signal"; subject: string; person?: string },
) {
  const code = parseChatLoginCommand(text)!;
  const rec = (await confirmChatLogin({
    code,
    idSecret: await chatLinkSecret(botCustody),
    sealKey: await chatLoginSealKey(botCustody),
    grant,
  }))!;
  relay.set(`${LINK_CODES_NAMESPACE}/${CHAT_LOGIN_LENS}/${rec.id}`, rec);
}
const readerOf = (relay: Map<string, unknown>) => ({
  get: async (h: string, l: string, k: string) =>
    relay.get(`${h}/${l}/${k}`) ?? null,
});

describe("chat sign-in", () => {
  it("is offered when the bot number and derived custody are there", () => {
    expect(publicConfigOf(build()).methods).toEqual(
      expect.arrayContaining(["whatsapp", "signal"]),
    );
    const none = build({ ...base, WHATSAPP_LOGIN_NUMBER: "", SIGNAL_LOGIN_NUMBER: "nope" });
    expect(publicConfigOf(none).methods).not.toContain("whatsapp");
    expect(publicConfigOf(none).methods).not.toContain("signal");
    expect(none.warnings.join()).toMatch(/SIGNAL_LOGIN_NUMBER/);
    const noCustody = build({ ...base, NOSTR_DERIVATION_SECRET: "" });
    expect(publicConfigOf(noCustody).methods).not.toContain("whatsapp");
    const off = build({ ...base, AUTH_METHODS: "email,telegram" });
    expect(publicConfigOf(off).methods).not.toContain("whatsapp");
  });

  it("pending until the bot sees the code, then the account — on the key its groups know", async () => {
    const ctx = build();
    const relay = new Map<string, unknown>();
    const s = await startChatSignIn(ctx, { provider: "whatsapp", returnTo: "/x" });
    if (!s.ok) throw new Error(s.error);
    expect(s.url).toBe(`https://wa.me/393330001111?text=login%20${s.code}`);
    expect(s.text).toBe(`login ${s.code}`);

    const reader = readerOf(relay);
    expect(await chatSignInStatus(ctx, { ticket: s.ticket, reader })).toMatchObject({
      ok: true,
      state: "pending",
    });

    await botConfirms(relay, s.text, chatMemberSubject("whatsapp", "555@lid"));
    const done = await chatSignInStatus(ctx, { ticket: s.ticket, reader });
    expect(done).toMatchObject({ ok: true, state: "done", returnTo: "/x" });
    if (!done.ok || done.state !== "done") return;
    expect(done.identity).toMatchObject({
      kind: "custodial",
      provider: "whatsapp",
      subject: "555@lid",
    });
    const res = await buildSessionResponse(done.identity, {
      custody: ctx.custody,
      policy: ctx.policy,
    });
    const member = await botCustody.deriveKey(chatMemberSubject("whatsapp", "555@lid"));
    expect(res.nostrPublicKey).toBe(member.publicKey);

    // Single use.
    expect(await chatSignInStatus(ctx, { ticket: s.ticket, reader })).toMatchObject({
      ok: false,
      status: 410,
    });
  });

  it("signs a linked account in as its Telegram person", async () => {
    const ctx = build();
    const relay = new Map<string, unknown>();
    const s = await startChatSignIn(ctx, { provider: "signal" });
    if (!s.ok) throw new Error(s.error);
    expect(s.url).toBe("https://signal.me/#p/+393330002222");
    await botConfirms(relay, s.text, {
      ...chatMemberSubject("signal", "aci-1"),
      person: "235114395",
    });
    const done = await chatSignInStatus(ctx, { ticket: s.ticket, reader: readerOf(relay) });
    expect(done).toMatchObject({
      ok: true,
      state: "done",
      identity: { kind: "telegram", profile: { id: "235114395" } },
    });
  });

  it("refuses an unknown app, a method that is off, a bad ticket", async () => {
    const ctx = build();
    expect(await startChatSignIn(ctx, { provider: "sms" })).toMatchObject({ ok: false, status: 400 });
    const off = build({ ...base, AUTH_METHODS: "email" });
    expect(await startChatSignIn(off, { provider: "whatsapp" })).toMatchObject({ ok: false, status: 404 });
    expect(
      await chatSignInStatus(ctx, { ticket: "x.y", reader: readerOf(new Map()) }),
    ).toMatchObject({ ok: false, status: 400 });
  });

  it("a record a different deployment sealed is not a sign-in", async () => {
    const ctx = build();
    const s = await startChatSignIn(ctx, { provider: "whatsapp" });
    if (!s.ok) throw new Error(s.error);
    const relay = new Map<string, unknown>();
    const foreign = custodyFromEnv({ NOSTR_DERIVATION_SECRET: "other" })!;
    const rec = (await confirmChatLogin({
      code: s.code,
      idSecret: await chatLinkSecret(botCustody),
      sealKey: await chatLoginSealKey(foreign),
      grant: { provider: "whatsapp", subject: "victim@lid" },
    }))!;
    relay.set(`${LINK_CODES_NAMESPACE}/${CHAT_LOGIN_LENS}/${rec.id}`, rec);
    expect(
      await chatSignInStatus(ctx, { ticket: s.ticket, reader: readerOf(relay) }),
    ).toMatchObject({ ok: false, status: 410 });
  });
});
