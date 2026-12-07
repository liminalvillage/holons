// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import type { ChatParticipant } from '@holons/core/sandbox';
import { createSecretCustody } from '@holons/core/auth';
import { createHoloSphere } from '@holons/core/holosphere';
import { billingSigner, createPremiumChecker } from '@holons/core/premium';
import type { ReplyInput } from './agent.js';
import { HolosphereChatBindings } from './bindings.js';
import { ChatSandbox, type GroupTurn } from './chatSandbox.js';
import { GroupHistories } from './history.js';
import { MembershipSync, type MembershipOps } from './membership.js';
import {
  createPremiumGate,
  premiumLinks,
  premiumStartParam,
  type PremiumGate,
} from './premium.js';
import { memoryStore } from './testing.js';

const BO: ChatParticipant = { id: 'bo' };

function setup(premium: PremiumGate, now = { t: 0 }) {
  const ops: MembershipOps = {
    botPubkey: 'bot',
    syncMembersLog: vi.fn(async () => ({
      founded: true,
      added: [],
      removed: [],
      changed: [],
    })),
    removeMember: vi.fn(async () => undefined),
    members: vi.fn(async () => new Map([['bot', 'admin' as const]])),
    getProfile: vi.fn(async () => ({})),
    putProfile: vi.fn(async () => undefined),
  };
  const agent = {
    reply: vi.fn(async (input: ReplyInput) => ({
      text: `ok ${input.holonId}`,
      images: [],
    })),
  };
  const sandbox = new ChatSandbox({
    provider: 'signal',
    surface: 'Signal',
    autoCreate: true,
    bindings: new HolosphereChatBindings(memoryStore(), 'signal'),
    histories: new GroupHistories(),
    membership: new MembershipSync(ops, id => `key-${id}`),
    agent,
    createHolon: vi.fn(async () => 'holon_1'),
    premium,
    now: () => now.t,
  });
  return { sandbox, agent };
}

const turn = (over: Partial<GroupTurn> = {}): GroupTurn => ({
  chatId: 'g1',
  chatName: 'Orto',
  participants: [BO],
  participant: BO,
  isOperator: false,
  text: 'add a task',
  ...over,
});

const fakeGate = (allowed: boolean): PremiumGate => ({
  allowed: vi.fn(async () => allowed),
  offer: () => 'OFFER',
  describe: async () => 'STATUS',
});

describe('premium links', () => {
  it('builds the Telegram deep link and the web page', () => {
    expect(premiumStartParam('-1001234')).toBe('premium_-1001234');
    expect(premiumStartParam('x'.repeat(80))).toBeNull();
    expect(
      premiumLinks('-1001', {
        telegramBot: '@HolonsBot',
        webUrl: 'https://dash.example/',
      })
    ).toEqual([
      'Telegram (Stars): https://t.me/HolonsBot?start=premium_-1001',
      'Card: https://dash.example/-1001/premium',
    ]);
  });
});

describe('ChatSandbox with premium', () => {
  it('runs the agent for a premium holon', async () => {
    const t = setup(fakeGate(true));
    expect(await t.sandbox.handleGroupMessage(turn())).toEqual({
      text: 'ok holon_1',
      images: [],
    });
  });

  it('offers premium instead of the agent, once per window', async () => {
    const now = { t: 0 };
    const t = setup(fakeGate(false), now);
    const voice = vi.fn(async () => 'heard');
    expect(await t.sandbox.handleGroupMessage(turn({ voice }))).toEqual({
      text: 'OFFER',
      images: [],
    });
    expect(t.agent.reply).not.toHaveBeenCalled();
    // No paid work either: the voice note is not transcribed.
    expect(voice).not.toHaveBeenCalled();
    expect(await t.sandbox.handleGroupMessage(turn())).toBeNull();
    now.t += 11 * 60 * 1000;
    expect((await t.sandbox.handleGroupMessage(turn()))?.text).toBe('OFFER');
  });

  it('keeps commands free and answers /premium', async () => {
    const t = setup(fakeGate(false));
    expect(
      (await t.sandbox.handleGroupMessage(turn({ text: '/help' })))?.text
    ).toContain('/premium');
    await t.sandbox.handleGroupMessage(turn()); // founds the holon
    expect(
      (await t.sandbox.handleGroupMessage(turn({ text: '/premium' })))?.text
    ).toBe('STATUS');
  });
});

describe('createPremiumGate on a holosphere', () => {
  it('operators comp and revoke; the gate follows', async () => {
    const hs = createHoloSphere({
      appName: 'premium-gate-test',
      store: { adapter: 'memory' },
    });
    const signer = await billingSigner(
      createSecretCustody({ secret: 'gate-secret' })
    );
    const checker = createPremiumChecker(hs as never, {
      mode: 'required',
      authorities: [signer.pubkey],
    });
    const gate = createPremiumGate({
      checker,
      hs: hs as never,
      billingSigner: signer,
      telegramBot: 'HolonsBot',
    });
    expect(await gate.allowed('h1')).toBe(false);
    expect(gate.offer('h1')).toContain('t.me/HolonsBot?start=premium_h1');
    const status = await gate.grant!('h1', 30, 'operator:test');
    expect(status.active).toBe(true);
    expect(await gate.allowed('h1')).toBe(true);
    expect(await gate.describe('h1')).toContain('has AI premium until');
    expect(await gate.revoke!('h1', 'operator:test')).toBe(1);
    expect(await gate.allowed('h1')).toBe(false);
  });

  it('says premium is not required when the deployment is off', async () => {
    const hs = createHoloSphere({
      appName: 'premium-gate-test',
      store: { adapter: 'memory' },
    });
    const gate = createPremiumGate({
      checker: createPremiumChecker(hs as never, {
        mode: 'off',
        authorities: [],
      }),
    });
    expect(await gate.allowed('h1')).toBe(true);
    expect(await gate.describe('h1')).toContain('not required');
    expect(gate.grant).toBeUndefined();
  });
});
