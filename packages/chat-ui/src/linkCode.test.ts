// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// /linkcode for people: `/linkcode me` in a group (sent only privately),
// `/linkcode` in a private chat (the one thing anyone may send the bot),
// `/linkcode <code>` in a private chat (this account joins a Telegram person),
// and the agent's link_code_create tool.
import { describe, expect, it, vi } from 'vitest';
import {
  LINK_CODES_LENS,
  LINK_CODES_NAMESPACE,
  issueLinkCode,
  redeemHolonLink,
  storeLinkCode,
  type ChatParticipant,
} from '@holons/core/sandbox';
import { getLinkedKeys } from '@holons/core/users';
import {
  CHAT_LOGIN_LENS,
  chatLoginId,
  hasSignedIn,
  openChatLogin,
} from '@holons/core/auth';
import type { ReplyInput } from './agent.js';
import { HolosphereChatBindings } from './bindings.js';
import {
  ChatSandbox,
  isDirectCommand,
  isLinkCodeCommand,
  type GroupTurn,
  LOGIN_ANSWER_WINDOW_MS,
} from './chatSandbox.js';
import { GroupHistories } from './history.js';
import { MembershipSync, type MembershipOps } from './membership.js';
import { createSandboxSession, LINK_CODE_TOOL } from './sandbox.js';
import { fakeToolSource, memoryStore } from './testing.js';

const SECRET = 'ab'.repeat(32);
const BO: ChatParticipant = { id: '393331234567', name: 'Bo' };
const BO_KEY = 'b'.repeat(64);
const BOT = 'f'.repeat(64);
const TG_ID = '77';
const TG_KEY = 'e'.repeat(64);
const NOW = 1_800_000_000_000;
const SEAL = new Uint8Array(32).fill(7);

function setup(
  over: {
    sendPrivate?: (p: ChatParticipant, text: string) => Promise<boolean>;
    linkCodes?: boolean;
    login?: boolean;
    publishes?: boolean;
    now?: () => number;
    /** Seats in the Telegram person's holon (the bot is admin there by default). */
    personSeats?: Map<string, 'admin' | 'member'>;
  } = {}
) {
  const store = memoryStore();
  const personSeats =
    over.personSeats ??
    new Map<string, 'admin' | 'member'>([
      [BOT, 'admin'],
      [TG_KEY, 'member'],
    ]);
  const ops: MembershipOps = {
    botPubkey: BOT,
    syncMembersLog: vi.fn(async () => ({
      founded: true,
      added: [],
      removed: [],
      changed: [],
    })),
    removeMember: vi.fn(async () => undefined),
    members: vi.fn(async (holon: string) =>
      holon === TG_ID ? personSeats : new Map([[BOT, 'admin' as const]])
    ),
    seatMembers: vi.fn(async (holon: string, keys: string[]) => {
      if (holon !== TG_ID || personSeats.get(BOT) !== 'admin') return [];
      for (const k of keys)
        if (!personSeats.has(k)) personSeats.set(k, 'member');
      return keys;
    }),
    getProfile: vi.fn(async () => ({})),
    putProfile: vi.fn(async () => undefined),
  };
  const sent: Array<{ to: ChatParticipant; text: string }> = [];
  const sendPrivate =
    over.sendPrivate ??
    (async (to: ChatParticipant, text: string) => {
      sent.push({ to, text });
      return true;
    });
  const replies: ReplyInput[] = [];
  const sandbox = new ChatSandbox({
    provider: 'whatsapp',
    surface: 'WhatsApp',
    autoCreate: true,
    bindings: new HolosphereChatBindings(memoryStore(), 'whatsapp'),
    histories: new GroupHistories(),
    // The member key is the opaque derived pubkey, never the phone number.
    membership: new MembershipSync(ops, () => BO_KEY),
    agent: {
      reply: vi.fn(async (input: ReplyInput) => {
        replies.push(input);
        return { text: 'ok', images: [] };
      }),
    },
    createHolon: vi.fn(async () => 'holon_1'),
    ...(over.linkCodes === false ? {} : { linkCodes: store }),
    linkSecret: SECRET,
    ...(over.login === false ? {} : { loginSealKey: SEAL }),
    publishesProfiles: over.publishes ?? false,
    telegramBot: '@HolonsBot',
    sendPrivate,
    now: over.now ?? (() => NOW),
  });
  return { sandbox, store, sent, replies, ops, personSeats };
}

const turn = (over: Partial<GroupTurn> = {}): GroupTurn => ({
  chatId: 'g1',
  chatName: 'Orto',
  participants: [BO],
  participant: BO,
  isOperator: false,
  text: '/linkcode me',
  ...over,
});

const codeIn = (text: string) =>
  /([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})/.exec(text)?.[1];

const records = (store: ReturnType<typeof memoryStore>) => [
  ...(store.data.get(`${LINK_CODES_NAMESPACE}/${LINK_CODES_LENS}`)?.values() ??
    []),
];

describe('/linkcode me in a group', () => {
  it('sends a personal code privately, never in the group; Telegram redeems it', async () => {
    const t = setup();
    const reply = await t.sandbox.handleGroupMessage(turn());
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].to).toBe(BO);
    const code = codeIn(t.sent[0].text)!;
    expect(t.sent[0].text).toContain(`/linkcode ${code}`);
    expect(t.sent[0].text).toContain('@HolonsBot');
    expect(reply?.text).toMatch(/private message/);
    expect(reply?.text).not.toContain(code);

    // only opaque ids are stored — no phone number
    const stored = records(t.store);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      scope: 'person',
      sourceProvider: 'whatsapp',
      issuedBy: BO_KEY,
    });
    expect(JSON.stringify(stored)).not.toContain(BO.id);

    // What the Telegram bot does with it: the one redemption.
    const res = await redeemHolonLink(t.store as never, {
      code,
      secret: SECRET,
      presence: {
        scope: 'person',
        account: { provider: 'telegram', key: TG_KEY, personalHolon: TG_ID },
      },
      seat: async (_b, keys) => keys,
      now: NOW + 60_000,
    });
    expect(res).toMatchObject({ ok: true, holonId: TG_ID, seated: [BO_KEY] });
    expect(await getLinkedKeys(t.store as never, { id: TG_ID })).toEqual([
      BO_KEY,
    ]);
  });

  it('makes no code at all when the private message cannot go', async () => {
    const t = setup({ sendPrivate: async () => false });
    const reply = await t.sandbox.handleGroupMessage(turn());
    expect(reply?.text).toMatch(/could not send you a private message/);
    expect(reply?.text).not.toMatch(/[A-Z2-9]{4}-[A-Z2-9]{4}/);
    expect(records(t.store)).toHaveLength(0);
  });

  it('a personal code is refused in a group', async () => {
    const t = setup();
    await t.sandbox.handleGroupMessage(turn());
    const code = codeIn(t.sent[0].text)!;
    const reply = await t.sandbox.handleGroupMessage(
      turn({ text: `/linkcode ${code}`, participant: { ...BO, admin: true } })
    );
    expect(reply?.text).toMatch(/personal code in a private chat/);
  });
});

describe('/linkcode in a private chat', () => {
  it('is the only DM command anyone may send', () => {
    expect(isLinkCodeCommand('/linkcode')).toBe(true);
    expect(isLinkCodeCommand('!LinkCode K7QM-3XRA')).toBe(true);
    expect(isLinkCodeCommand('/linkcodes')).toBe(false);
    expect(isLinkCodeCommand('groups')).toBe(false);
  });

  it('answers with a personal code right there', async () => {
    const t = setup();
    expect(
      await t.sandbox.directMessage({ participant: BO, text: 'groups' })
    ).toBeNull();
    const out = await t.sandbox.directMessage({
      participant: BO,
      text: '/linkcode',
    });
    expect(out).toContain(`/linkcode ${codeIn(out!)}`);
    expect(t.sent).toHaveLength(0);
    expect(records(t.store)[0]).toMatchObject({ scope: 'person' });
  });

  it('redeems a Telegram code: seats this account in the person and projects it', async () => {
    const t = setup();
    const { code, record } = issueLinkCode({
      scope: 'person',
      provider: 'telegram',
      key: TG_KEY,
      personalHolon: TG_ID,
      secret: SECRET,
      now: NOW,
    });
    await storeLinkCode(t.store as never, record);
    const out = await t.sandbox.directMessage({
      participant: BO,
      text: `/linkcode ${code.toLowerCase()}`,
    });
    expect(out).toMatch(/now one person/);
    expect(t.personSeats.get(BO_KEY)).toBe('member');
    expect(t.ops.seatMembers).toHaveBeenCalledWith(TG_ID, [BO_KEY]);
    expect(await getLinkedKeys(t.store as never, { id: TG_ID })).toEqual([
      BO_KEY,
    ]);
    expect(
      await t.sandbox.directMessage({
        participant: BO,
        text: `/linkcode ${code}`,
      })
    ).toMatch(/already used/);
  });

  it("refuses (and keeps the code) when this bot is no ambassador of the person's holon", async () => {
    const t = setup({
      personSeats: new Map([['a'.repeat(64), 'admin']]),
    });
    const { code, record } = issueLinkCode({
      scope: 'person',
      provider: 'telegram',
      key: TG_KEY,
      personalHolon: TG_ID,
      secret: SECRET,
      now: NOW,
    });
    await storeLinkCode(t.store as never, record);
    const out = await t.sandbox.directMessage({
      participant: BO,
      text: `/linkcode ${code}`,
    });
    expect(out).toMatch(/other way round/);
    expect(records(t.store)[0].usedAt).toBeUndefined();
  });

  it('refuses its own code and a WhatsApp↔Signal merge', async () => {
    const t = setup();
    const own = codeIn(
      (await t.sandbox.directMessage({ participant: BO, text: '/linkcode' }))!
    )!;
    expect(
      await t.sandbox.directMessage({
        participant: BO,
        text: `/linkcode ${own}`,
      })
    ).toMatch(/this very account/);
    const sig = issueLinkCode({
      scope: 'person',
      provider: 'signal',
      key: 'd'.repeat(64),
      secret: SECRET,
      now: NOW,
    });
    await storeLinkCode(t.store as never, sig.record);
    expect(
      await t.sandbox.directMessage({
        participant: BO,
        text: `/linkcode ${sig.code}`,
      })
    ).toMatch(/lives on Telegram/);
  });

  it('says so when link codes are not configured', async () => {
    const t = setup({ linkCodes: false });
    expect(
      await t.sandbox.directMessage({ participant: BO, text: '/linkcode' })
    ).toMatch(/not enabled/);
  });
});

describe('link_code_create tool', () => {
  it('the sandbox hands the agent a linkCode action for the speaker', async () => {
    const t = setup();
    await t.sandbox.handleGroupMessage(turn({ text: 'link my telegram' }));
    const out = await t.replies[0].linkCode!('person');
    expect(out).toMatch(/private message/);
    expect(out).not.toMatch(/[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}/);
    expect(t.sent).toHaveLength(1);
    const none = setup({ linkCodes: false });
    await none.sandbox.handleGroupMessage(turn({ text: 'link my telegram' }));
    expect(none.replies[0].linkCode).toBeUndefined();
  });

  it('a group code through the agent goes privately or not at all', async () => {
    const t = setup({ sendPrivate: async () => false });
    await t.sandbox.handleGroupMessage(
      turn({ text: '/create', isOperator: true })
    );
    await t.sandbox.handleGroupMessage(
      turn({ text: 'link this group to signal', isOperator: true })
    );
    const out = await t.replies[0].linkCode!('group');
    expect(out).toMatch(/did not make a code/);
    expect(records(t.store)).toHaveLength(0);
  });

  it('is offered only with a linkCode action, and passes the scope', async () => {
    const without = createSandboxSession({
      source: fakeToolSource(),
      holonId: 'holon_1',
      actor: { id: BO_KEY, isAdmin: false },
    });
    expect(without.tools.map(t => t.name)).not.toContain(LINK_CODE_TOOL.name);
    const linkCode = vi.fn(async () => 'I sent you a private message.');
    const s = createSandboxSession({
      source: fakeToolSource(),
      holonId: 'holon_1',
      actor: { id: BO_KEY, isAdmin: false },
      linkCode,
    });
    expect(s.tools.map(t => t.name)).toContain(LINK_CODE_TOOL.name);
    const res = await s.dispatch({
      id: '1',
      name: LINK_CODE_TOOL.name,
      input: { scope: 'group' },
    });
    expect(res).toEqual({
      id: '1',
      content: 'I sent you a private message.',
      isError: false,
    });
    await s.dispatch({ id: '2', name: LINK_CODE_TOOL.name, input: {} });
    expect(linkCode.mock.calls).toEqual([['group'], ['person']]);
    expect(s.audit).toEqual([
      { name: LINK_CODE_TOOL.name, ok: true },
      { name: LINK_CODE_TOOL.name, ok: true },
    ]);
  });
});

describe('login <code> in a private chat (sign in on the web)', () => {
  const logins = (store: ReturnType<typeof memoryStore>) => [
    ...(store.data
      .get(`${LINK_CODES_NAMESPACE}/${CHAT_LOGIN_LENS}`)
      ?.values() ?? []),
  ];
  const open = (raw: unknown, code: string) =>
    openChatLogin(raw, {
      id: chatLoginId(code, SECRET),
      provider: 'whatsapp',
      sealKey: SEAL,
      now: NOW / 1000 + 1,
    });

  it('says a sign-in makes the profile public, and marks the person only on YES', async () => {
    const t = setup({ publishes: true });
    const say = (text: string) =>
      t.sandbox.directMessage({ participant: BO, text });
    expect(await say('login K7QM-3XRA')).toMatch(/name and photo public/);
    expect(await hasSignedIn(t.store, SECRET, BO_KEY)).toBe(false);
    expect(await say('yes')).toContain('public Holons profile');
    expect(await hasSignedIn(t.store, SECRET, BO_KEY)).toBe(true);

    const off = setup(); // CHAT_PUBLISH_PROFILES=false
    for (const text of ['login K7QM-3XRA', 'yes'])
      expect(
        await off.sandbox.directMessage({ participant: BO, text })
      ).not.toContain('public');
    expect(logins(off.store)).toHaveLength(1);
    expect(await hasSignedIn(off.store, SECRET, BO_KEY)).toBe(false);
  });

  it('is a DM anyone may send', () => {
    expect(isDirectCommand('login K7QM-3XRA')).toBe(true);
    expect(isDirectCommand('/linkcode')).toBe(true);
    expect(isDirectCommand('logins')).toBe(false);
  });

  it('asks first, and confirms nothing until the same account says YES', async () => {
    const t = setup();
    const asked = await t.sandbox.directMessage({
      participant: BO,
      text: 'login k7qm-3xra',
    });
    // The code is said back, so the person can hold it against their page.
    expect(asked).toMatch(/K7QM-3XRA/);
    expect(asked).toMatch(/Reply YES only if/);
    expect(logins(t.store)).toHaveLength(0);
    // Somebody else's YES is not an answer to this account's question.
    expect(t.sandbox.isLoginAnswer({ id: 'someone-else@lid' }, 'yes')).toBe(
      false
    );
    expect(t.sandbox.isLoginAnswer(BO, 'yes please do it')).toBe(false);
    expect(t.sandbox.isLoginAnswer(BO, ' Sì! ')).toBe(true);
    expect(logins(t.store)).toHaveLength(0);
  });

  it('NO cancels, and a YES after that confirms nothing', async () => {
    const t = setup();
    await t.sandbox.directMessage({ participant: BO, text: 'login K7QM-3XRA' });
    expect(
      await t.sandbox.directMessage({ participant: BO, text: 'No' })
    ).toMatch(/nobody was signed in/);
    expect(t.sandbox.isLoginAnswer(BO, 'yes')).toBe(false);
    expect(
      await t.sandbox.directMessage({ participant: BO, text: 'yes' })
    ).toBeNull();
    expect(logins(t.store)).toHaveLength(0);
  });

  it('a YES that comes too late is no answer', async () => {
    let now = NOW;
    const t = setup({ now: () => now });
    await t.sandbox.directMessage({ participant: BO, text: 'login K7QM-3XRA' });
    now += LOGIN_ANSWER_WINDOW_MS;
    expect(t.sandbox.isLoginAnswer(BO, 'yes')).toBe(false);
    expect(logins(t.store)).toHaveLength(0);
  });

  it('confirms the code for this account, sealed: no phone number on the relays', async () => {
    const t = setup();
    await t.sandbox.directMessage({
      participant: BO,
      text: 'login k7qm-3xra',
    });
    const out = await t.sandbox.directMessage({ participant: BO, text: 'YES' });
    expect(out).toMatch(/go back to the sign-in page/);
    const stored = logins(t.store);
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored[0])).not.toContain(BO.id);
    expect(await open(stored[0], 'K7QM-3XRA')).toEqual({
      ok: true,
      grant: { provider: 'whatsapp', subject: BO.id },
    });
  });

  it('carries the Telegram person a linked account belongs to', async () => {
    const t = setup();
    const { code, record } = issueLinkCode({
      scope: 'person',
      provider: 'telegram',
      key: TG_KEY,
      personalHolon: TG_ID,
      secret: SECRET,
      now: NOW,
    });
    await storeLinkCode(t.store as never, record);
    await t.sandbox.directMessage({
      participant: BO,
      text: `/linkcode ${code}`,
    });
    await t.sandbox.directMessage({ participant: BO, text: 'login K7QM-3XRA' });
    await t.sandbox.directMessage({ participant: BO, text: 'yes' });
    const v = await open(logins(t.store)[0], 'K7QM-3XRA');
    expect(v.ok && v.grant.person).toBe(TG_ID);
  });

  it('asks for the code, limits attempts, and is off without a seal key', async () => {
    const t = setup();
    expect(
      await t.sandbox.directMessage({ participant: BO, text: 'login' })
    ).toMatch(/Send the code/);
    for (let i = 0; i < 5; i++) {
      await t.sandbox.directMessage({
        participant: BO,
        text: 'login K7QM-3XRA',
      });
      await t.sandbox.directMessage({ participant: BO, text: 'yes' });
    }
    expect(
      await t.sandbox.directMessage({
        participant: BO,
        text: 'login K7QM-3XRA',
      })
    ).toMatch(/Too many/);
    expect(logins(t.store)).toHaveLength(1); // same code, same record id

    const off = setup({ login: false });
    expect(
      await off.sandbox.directMessage({
        participant: BO,
        text: 'login K7QM-3XRA',
      })
    ).toMatch(/not enabled/);
    expect(logins(off.store)).toHaveLength(0);
  });
});
