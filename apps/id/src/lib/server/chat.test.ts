// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Sign in with WhatsApp, end to end: this server, a real ID signer (its
// control API on loopback, lazy import on), and a bot that confirms codes
// the way the WhatsApp bot does (core's confirmChatLogin + storeChatLogin)
// into a relay kept in memory.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Server } from "node:http";
import type { Cookies } from "@sveltejs/kit";
import { generateSecretKey } from "nostr-tools/pure";
import {
  chatLinkSecret,
  chatLoginSealKey,
  chatMemberSubject,
  confirmChatLogin,
  createSecretCustody,
  custodyFromEnv,
  parseChatLoginCommand,
  storeChatLogin,
  withRotation,
} from "@holons/core/auth";
import { enterAccount, provenOfSession } from "@holons/auth-server";
import {
  createMemoryStore,
  createSignerService,
  startControlServer,
} from "@holons/signer";
import { buildIdContext, type IdContext } from "./context";
import { pendingChat, pollChat, startChat } from "./chat";
import { currentSession, methodsFor, signIn } from "./who";

const DERIVATION_SECRET = "derivation-secret-for-tests";
const API_SECRET = "s".repeat(48);
const NUMBER = "393330001111";
const LID = "123456789012345@lid";
const TRIP =
  "/authorize?client_id=kronos&redirect_uri=https%3A%2F%2Fkronos.example%2F&response_type=code&code_challenge=" +
  "c".repeat(43) +
  "&code_challenge_method=S256&state=xyz";

/** A browser: what SvelteKit's `cookies` does, in a map. */
function browser(): Cookies & { jar: Map<string, string> } {
  const jar = new Map<string, string>();
  return {
    jar,
    get: (name: string) => jar.get(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
    serialize: () => "",
  } as unknown as Cookies & { jar: Map<string, string> };
}

/** The relays, as far as chat logins go. */
const relay = new Map<string, unknown>();
const reader = {
  get: async (h: string, l: string, k: string) =>
    relay.get(`${h}/${l}/${k}`) ?? null,
};

/** The WhatsApp bot: `login <code>` from an account (chat-ui chatSandbox). */
const botCustody = custodyFromEnv({
  NOSTR_DERIVATION_SECRET: DERIVATION_SECRET,
})!;
async function botReceives(text: string, from: string, person?: string) {
  const record = await confirmChatLogin({
    code: parseChatLoginCommand(text)!,
    idSecret: await chatLinkSecret(botCustody),
    sealKey: await chatLoginSealKey(botCustody),
    grant: {
      ...chatMemberSubject("whatsapp", from),
      ...(person ? { person } : {}),
    },
  });
  const db = {
    put: async (h: string, l: string, r: { id: string }) => {
      relay.set(`${h}/${l}/${r.id}`, r);
      return true;
    },
  };
  await storeChatLogin(
    db as unknown as Parameters<typeof storeChatLogin>[0],
    record!,
  );
}

const url = new URL("https://id.example/chat/whatsapp/status");
let http: Server;
let ctx: IdContext;
let pollLimit: IdContext["limits"]["chat"]["poll"];
let bunker = "";

function idEnv(signerUrl: string, jwt = "j".repeat(48)) {
  return {
    ID_JWT_SECRET: jwt,
    ID_SIGNER_URL: signerUrl,
    ID_SIGNER_PUBKEY: bunker,
    ID_SIGNER_API_SECRET: API_SECRET,
    WHATSAPP_LOGIN_NUMBER: `+${NUMBER}`,
    HOLONS_APP_CLIENTS: JSON.stringify({
      kronos: {
        name: "KronOS",
        redirects: ["https://kronos.example/"],
        custody: "device",
        firstParty: true,
      },
      mailonly: {
        name: "Mail",
        redirects: ["https://mail.example/"],
        methods: ["email"],
      },
    }),
  };
}

beforeAll(async () => {
  const service = createSignerService({
    store: createMemoryStore(),
    custody: withRotation(
      createSecretCustody({ secret: "kek-for-tests", keyId: "kek:test" }),
    ),
    bunkerSecretKey: generateSecretKey(),
    relays: ["ws://127.0.0.1:1"],
    importFrom: createSecretCustody({ secret: DERIVATION_SECRET }),
    importProviders: ["telegram", "whatsapp"],
  });
  bunker = service.bunkerPubkey;
  http = await startControlServer({ service, secret: API_SECRET, port: 0 });
  const addr = http.address();
  ctx = buildIdContext(
    idEnv(
      `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`,
    ),
    {
      production: false,
    },
  );
  // The other specs poll as fast as they run; one below checks the limit.
  pollLimit = ctx.limits.chat.poll;
  ctx.limits.chat.poll = { hit: () => true };
});
afterAll(() => new Promise<void>((r) => http.close(() => r())));
afterEach(() => vi.useRealTimers());

const signerUrl = () => {
  const addr = http.address();
  return `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
};

const start = (
  cookies: Cookies,
  opts: { link?: boolean; returnTo?: string } = {},
) =>
  startChat(cookies, url, ctx, "whatsapp", {
    link: !!opts.link,
    returnTo: opts.returnTo ?? null,
    ip: "1.2.3.4",
  });

describe("sign in with WhatsApp", () => {
  it("is offered where the bot's number is set, to the apps that show it", () => {
    expect(ctx.problems).toEqual([]);
    expect(methodsFor(ctx).chats).toEqual([
      { id: "whatsapp", label: "WhatsApp" },
    ]);
    expect(methodsFor(ctx, ctx.clients.get("mailonly")).chats).toEqual([]);
    const none = buildIdContext(
      { ...idEnv("http://127.0.0.1:1"), WHATSAPP_LOGIN_NUMBER: "" },
      { production: false },
    );
    expect(methodsFor(none).chats).toEqual([]);
  });

  it("pending, then done: back on the app's trip, as the member the bot's groups know", async () => {
    const a = browser();
    const s = await start(a, { returnTo: TRIP });
    if (!s.ok) throw new Error(s.error);
    expect(s.pending.url).toBe(
      `https://wa.me/${NUMBER}?text=login%20${s.pending.code}`,
    );
    expect(s.pending.text).toBe(`login ${s.pending.code}`);
    // Nothing the browser holds names the code's record in the clear.
    expect(pendingChat(a)!.ticket).not.toContain(s.pending.code);

    expect(await pollChat(a, url, ctx, "whatsapp", reader)).toMatchObject({
      state: "pending",
    });
    await botReceives(`login ${s.pending.code.toLowerCase()}`, LID);
    const kept = a.jar.get("id_chat")!;
    expect(await pollChat(a, url, ctx, "whatsapp", reader)).toEqual({
      state: "done",
      to: TRIP,
    });
    expect(a.jar.has("id_chat")).toBe(false);

    const session = await currentSession(a, ctx);
    expect(session?.identity).toMatchObject({
      kind: "custodial",
      provider: "whatsapp",
      subject: LID,
    });
    // The app's redemption opens the account: the key the bot derives for this account.
    const entered = await enterAccount(
      ctx.auth.signer!,
      provenOfSession(session!.identity)!,
      { fresh: true },
    );
    expect(entered).toMatchObject({ ok: true, created: true });
    if (!entered.ok) throw new Error(entered.reason);
    expect(entered.pubkey).toBe(
      botCustody.deriveKeySync!(chatMemberSubject("whatsapp", LID)).publicKey,
    );

    // A replayed ticket: the same browser state again, after it was used.
    a.jar.set("id_chat", kept);
    expect(await pollChat(a, url, ctx, "whatsapp", reader)).toEqual({
      state: "used",
    });
  });

  it("another browser's code is not this browser's, and a ticket from elsewhere is nothing", async () => {
    const a = browser();
    const b = browser();
    const sa = await start(a);
    const sb = await start(b);
    if (!sa.ok || !sb.ok) throw new Error("refused");
    await botReceives(`login ${sa.pending.code}`, "999@lid");
    expect(await pollChat(b, url, ctx, "whatsapp", reader)).toMatchObject({
      state: "pending",
    });
    // B carries a ticket another server signed, for A's confirmed code.
    const other = buildIdContext(idEnv(signerUrl(), "k".repeat(48)), {
      production: false,
    });
    const c = browser();
    const sc = await startChat(c, url, other, "whatsapp", {
      link: false,
      ip: "5.6.7.8",
    });
    if (!sc.ok) throw new Error(sc.error);
    b.jar.set("id_chat", c.jar.get("id_chat")!);
    expect(await pollChat(b, url, ctx, "whatsapp", reader)).toEqual({
      state: "gone",
    });
    // A still finishes.
    expect(await pollChat(a, url, ctx, "whatsapp", reader)).toMatchObject({
      state: "done",
    });
    // No sign-in under way at all.
    expect(await pollChat(browser(), url, ctx, "whatsapp", reader)).toEqual({
      state: "none",
    });
  });

  it("an expired code says so", async () => {
    const a = browser();
    const s = await start(a);
    if (!s.ok) throw new Error(s.error);
    await botReceives(`login ${s.pending.code}`, "555@lid");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    expect(await pollChat(a, url, ctx, "whatsapp", reader)).toEqual({
      state: "expired",
    });
  });

  it("a chat account linked to a Telegram person arrives as that person", async () => {
    const a = browser();
    const s = await start(a);
    if (!s.ok) throw new Error(s.error);
    await botReceives(`login ${s.pending.code}`, "777@lid", "4242");
    expect(await pollChat(a, url, ctx, "whatsapp", reader)).toEqual({
      state: "done",
      to: "/account",
    });
    expect((await currentSession(a, ctx))?.identity).toMatchObject({
      kind: "telegram",
      profile: { id: "4242" },
    });
  });

  it("added from /account, it opens that account and signs nobody else in", async () => {
    const a = browser();
    const email = {
      kind: "custodial" as const,
      provider: "email" as const,
      subject: "ann@example.org",
      profile: { email: "ann@example.org" },
    };
    await signIn(a, url, ctx, email);
    const mine = await enterAccount(ctx.auth.signer!, provenOfSession(email)!, {
      fresh: true,
    });
    if (!mine.ok) throw new Error(mine.reason);
    const s = await start(a, { link: true });
    if (!s.ok) throw new Error(s.error);
    expect(s.pending.link).toBe(true);
    await botReceives(`login ${s.pending.code}`, "888@lid");
    expect(await pollChat(a, url, ctx, "whatsapp", reader)).toEqual({
      state: "done",
      to: "/account?added=ok",
    });
    expect((await currentSession(a, ctx))?.identity).toMatchObject({
      provider: "email",
    });
    expect(
      await ctx.auth.signer!.resolveSignIn("whatsapp:888@lid"),
    ).toMatchObject({ account: mine.account });
  });

  it("a link asked for by someone signed out is a plain sign-in", async () => {
    const s = await start(browser(), { link: true });
    expect(s.ok && s.pending.link).toBe(false);
  });
  it("answers a poll that comes too fast without asking the relays again", async () => {
    const a = browser();
    const s = await start(a);
    if (!s.ok) throw new Error(s.error);
    ctx.limits.chat.poll = pollLimit;
    let asked = 0;
    const counting = {
      get: async (h: string, l: string, k: string) => (
        asked++,
        reader.get(h, l, k)
      ),
    };
    for (let i = 0; i < 6; i++)
      expect(await pollChat(a, url, ctx, "whatsapp", counting)).toMatchObject({
        state: "pending",
      });
    expect(asked).toBe(2);
    ctx.limits.chat.poll = { hit: () => true };
  });
});
