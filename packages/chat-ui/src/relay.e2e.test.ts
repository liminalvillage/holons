// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * What a member asks for in a group reaches the relay. The whole chat path,
 * minus the transport and the model: the bot's real HoloSphere (the one
 * factory, enforced reads, projections) against an in-process relay, the
 * real tool set mounted in process, a holon founded and seated as a group
 * would be, and every call sent through the sandbox dispatch the agent uses.
 * Each write is then looked up ON THE RELAY — a signed event in the group's
 * holon, in the deployment's namespace — never in the local store.
 *
 * It also keeps the tool list honest: `registerAllTools` skips a domain file
 * that fails to load, so a broken file would silently take its tools away.
 */
import { hasSignedIn, markSignedIn } from '@holons/core/auth';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHolon } from '@holons/core/holons';
import { signerFromSecretKey } from '@holons/core/holosphere';
import { classifySandboxTool } from '@holons/core/sandbox';
import { startRelay } from '../../holosphere/spike/mini-relay.js';
import { chatKeys, type ChatKeys } from './keys.js';
import { coreMembershipOps, MembershipSync } from './membership.js';
import { createSandboxSession } from './sandbox.js';
import { createInProcessToolSource, type ToolSource } from './toolSource.js';

const APP = 'ParityE2E';
const HEX = (n: number) =>
  Array.from({ length: 64 }, (_, i) => ((i * 7 + n) % 16).toString(16)).join(
    ''
  );

interface RelayEvent {
  kind: number;
  pubkey: string;
  created_at: number;
  tags: string[][];
  content: string;
}

let relay: Awaited<ReturnType<typeof startRelay>>;
let dir: string;
let hs: any;
let botPubkey: string;
let source: ToolSource;
let keys: ChatKeys;
let holon: string;
let beforeSignIn: RelayEvent[] = [];
const saved: Record<string, string | undefined> = {};

const ADA = { id: '393330000001@s.whatsapp.net', admin: true, name: 'Ada' };
const BO = { id: '393330000002@s.whatsapp.net', name: 'Bo' };

function setEnv(vars: Record<string, string>) {
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
}

const tag = (e: RelayEvent, name: string) =>
  e.tags.find(t => t[0] === name)?.[1];

/** The holon's events on the relay, optionally of one lens. */
function onRelay(lens?: string): RelayEvent[] {
  return (relay.events() as RelayEvent[]).filter(
    e => tag(e, 'h') === holon && (!lens || tag(e, 'l') === lens)
  );
}

/** Wait until the relay holds an event of this lens that `match` accepts. */
async function reached(
  lens: string,
  match: (item: any, e: RelayEvent) => boolean,
  ms = 4000
): Promise<{ item: any; event: RelayEvent }> {
  const until = Date.now() + ms;
  for (;;) {
    for (const e of onRelay(lens)) {
      let item: any = null;
      try {
        item = JSON.parse(e.content);
      } catch {
        item = null;
      }
      if (item && match(item, e)) return { item, event: e };
    }
    if (Date.now() > until)
      throw new Error(
        `nothing matching reached the relay in "${lens}" (it holds: ${
          onRelay(lens)
            .map(e => tag(e, 'd'))
            .join(', ') || 'nothing'
        })`
      );
    await new Promise(r => setTimeout(r, 40));
  }
}

function as(p: { id: string; name?: string; admin?: boolean }) {
  const actor = {
    id: keys.memberPubkey(p.id),
    name: p.name,
    isAdmin: Boolean(p.admin),
  };
  const session = createSandboxSession({ source, holonId: holon, actor });
  let n = 0;
  return {
    id: actor.id,
    tools: session.tools.map(t => t.name),
    async call(name: string, input: Record<string, unknown> = {}) {
      const res = await session.dispatch({ id: `c${++n}`, name, input });
      let json: any = null;
      try {
        json = JSON.parse(res.content);
      } catch {
        json = null;
      }
      return { ...res, json };
    },
    /** A call that must succeed: fails the test with the tool's own words. */
    async ok(name: string, input: Record<string, unknown> = {}) {
      const res = await this.call(name, input);
      if (res.isError) throw new Error(`${name} failed: ${res.content}`);
      return res.json;
    },
  };
}

beforeAll(async () => {
  relay = await startRelay();
  dir = mkdtempSync(join(tmpdir(), 'chat-e2e-'));
  setEnv({
    HOLOSPHERE_RELAYS: relay.url,
    SHIFTS_RELAYS: relay.url,
    HOLOSPHERE_STORE_DIR: join(dir, 'store'),
    HOLOSPHERE_NSEC: HEX(1),
    NOSTR_DERIVATION_SECRET: HEX(2),
    XDG_CONFIG_HOME: join(dir, 'config'),
    HOLONS_APP: APP,
  });
  const { createBotHoloSphere } = await import('./runtime/holosphere.js');
  const bot = await createBotHoloSphere(APP, 'whatsapp');
  hs = bot.hs;
  botPubkey = String(hs.currentPubkey).toLowerCase();
  keys = (await chatKeys('whatsapp'))!;
  // A group meets the bot: a holon is founded and its participants seated.
  holon = (
    await createHolon(hs, signerFromSecretKey(bot.privateKey), {
      appName: APP,
      name: 'Orto',
    })
  ).holon;
  const membership = new MembershipSync(
    await coreMembershipOps(hs),
    id => keys.memberPubkey(id),
    undefined,
    {
      signerOf: id => keys.memberSigner(id),
      signedIn: pk => hasSignedIn(hs, keys.linkSecret, pk),
    }
  );
  const binding = {
    provider: 'whatsapp',
    chatId: 'g1@g.us',
    holonId: holon,
    mode: 'created',
  } as never;
  // Nobody has signed in: they are seated, and no name leaves the bot.
  await membership.syncGroup(binding, [ADA, BO]);
  await new Promise(r => setTimeout(r, 300));
  beforeSignIn = relay.events().map((e: RelayEvent) => ({ ...e }));
  for (const p of [ADA, BO])
    await markSignedIn(hs, keys.linkSecret, keys.memberPubkey(p.id));
  await membership.syncGroup(binding, [ADA, BO]);
  source = await createInProcessToolSource({
    holosphere: hs,
    signerSecret: bot.privateKey,
    memberSigner: id => keys.signerForPubkey(id),
  });
}, 120000);

afterAll(async () => {
  await source?.close().catch(() => undefined);
  try {
    await hs?.close?.();
  } catch {
    /* already closed */
  }
  await relay?.close();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('names on the relay', () => {
  it('appear only once their owner has signed in', async () => {
    expect(beforeSignIn.length).toBeGreaterThan(0); // the holon and its seats
    expect(beforeSignIn.some(e => e.kind === 0)).toBe(false);
    expect(JSON.stringify(beforeSignIn)).not.toMatch(/first_name|chatName/);
    const { item } = await reached('users', u => u.first_name === 'Bo');
    expect(item.id).toBe(keys.memberPubkey(BO.id));
  });
});

describe('the group and its members are on the relay', () => {
  it('founds the holon and seats the participants in its signed log', async () => {
    const members = onRelay('_members');
    expect(members.some(e => tag(e, 'd') === `${holon}/_members/genesis`)).toBe(
      true
    );
    for (const p of [ADA, BO])
      expect(
        members.some(e =>
          String(tag(e, 'd')).includes(`add:${keys.memberPubkey(p.id)}`)
        )
      ).toBe(true);
    for (const e of members) {
      expect(e.pubkey).toBe(botPubkey);
      expect(tag(e, 'n')).toBe(APP);
    }
  });
});

describe('the tool set a group gets', () => {
  /** Every capability the Telegram bot has a command or button for. */
  const MEMBER = [
    'task_create',
    'task_update',
    'task_assign',
    'task_complete',
    'task_add_participant',
    'task_toggle_appreciation',
    'expense_create',
    'expense_balance',
    'calendar_event_create',
    'calendar_rsvp_toggle',
    'checklist_create',
    'subtask_add',
    'subtask_toggle',
    'shopping_item_create',
    'shopping_item_toggle',
    'library_item_add',
    'library_borrow',
    'library_return',
    'need_create',
    'offer_create',
    'tag_add',
    'tag_get',
    'reminder_create',
    'stock_item_upsert',
    'stock_record',
    'role_toggle_participant',
    'user_values_add',
    'user_needs_add',
    'flow_claim_record',
    'governance_vote_record',
    'content_search',
    'dna_get',
    'task_delete',
    'task_toggle_stop',
    'task_log_time',
    'appreciation_create',
    'checklist_delete',
    'expense_update_split',
    'user_remove',
    'lunation_now',
    'shift_list',
    'shift_mine',
    'shift_take',
    'shift_drop',
  ];
  const ADMIN = [
    'settings_save',
    'equation_save',
    'role_create',
    'role_remove',
    'privacy_lock',
    'holon_join_requests',
    'holon_join_approve',
    'holon_join_decline',
    'protocol_policy_set',
    'flow_claim_verdict',
    'role_update',
    'settings_patch',
  ];

  it('loads every tool domain', () => {
    const names = source.tools.map(t => t.name);
    for (const name of [
      'dna_get',
      'shift_list',
      'lunation_now',
      'appreciation_create',
      'pot_rights_state',
      'privacy_of',
    ])
      expect(names, name).toContain(name);
  });

  it('offers members the member tools and keeps the admin ones from them', () => {
    const bo = as(BO).tools;
    for (const name of MEMBER) expect(bo, name).toContain(name);
    for (const name of ADMIN) expect(bo, name).not.toContain(name);
  });

  it('offers admins both', () => {
    const ada = as(ADA).tools;
    for (const name of [...MEMBER, ...ADMIN]) expect(ada, name).toContain(name);
  });

  it('never offers a tool that reaches another holon', () => {
    for (const t of source.tools) {
      const cls = classifySandboxTool(t);
      if (
        /^(federation_|global_|lens_put|lens_delete|command_execute)/.test(
          t.name
        )
      )
        expect(cls.access, t.name).toBe('denied');
    }
  });
});

describe('what a member does reaches the relay, signed, in the group holon', () => {
  it('a task: created, joined, changed, completed', async () => {
    const bo = as(BO);
    const made = await bo.ok('task_create', {
      title: 'Fix the gate',
      persist: true,
    });
    const id = String(made.task?.id ?? made.id ?? made.quest?.id);
    const first = await reached('quests', q => q.id === id);
    expect(first.item.title).toBe('Fix the gate');
    expect(first.event.pubkey).toBe(botPubkey);
    expect(first.event.kind).toBe(30078);
    expect(tag(first.event, 'd')).toBe(`${holon}/quests/${id}`);
    expect(tag(first.event, 'n')).toBe(APP);

    await bo.ok('task_add_participant', {
      taskId: id,
      user: { id: bo.id, first_name: 'Bo' },
    });
    await reached(
      'quests',
      q =>
        q.id === id && (q.participants ?? []).some((p: any) => p.id === bo.id)
    );
    // The ledger is derived by core from the same write.
    await reached('rea_events', (_i, e) => String(tag(e, 'd')).includes(id));

    await bo.ok('task_complete', { taskId: id });
    await reached('quests', q => q.id === id && q.status === 'completed');
  });

  it('an expense', async () => {
    const bo = as(BO);
    await bo.ok('expense_create', {
      expense: JSON.stringify({
        id: 'seeds-1',
        amount: 12,
        currency: 'EUR',
        description: 'Seeds',
        paidBy: bo.id,
      }),
      persist: true,
    });
    const { item } = await reached('expenses', x => x.description === 'Seeds');
    expect(item.amount).toBe(12);
  });

  it('a shopping item, a tag, a reminder', async () => {
    const bo = as(BO);
    await bo.ok('shopping_item_create', {
      item: JSON.stringify('milk'),
      persist: true,
    });
    await reached('checklists', c => JSON.stringify(c).includes('milk'));
    await bo.ok('tag_add', {
      keyword: 'wifi',
      text: 'the password is on the fridge',
    });
    await reached('tags', t => JSON.stringify(t).includes('fridge'));
    await bo.ok('reminder_create', {
      text: 'water the tomatoes',
      fireAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    await reached('reminders', r => JSON.stringify(r).includes('tomatoes'));
  });
});

describe('what the Telegram card and commands do, from a group', () => {
  it('a recurring task: one repeat ticked off, the series stays open', async () => {
    const bo = as(BO);
    const made = await bo.ok('task_create', {
      title: 'Bins out',
      when: '2026-01-05',
      frequency: 'weekly',
      persist: true,
    });
    const id = String(made.task?.id ?? made.id ?? made.quest?.id);
    await reached('quests', q => q.id === id && q.frequency === 'weekly');
    await bo.ok('task_add_participant', {
      taskId: id,
      user: { id: bo.id, first_name: 'Bo' },
    });
    const done = await bo.ok('task_complete', { taskId: id });
    expect(done.recurring).toBe(true);
    const { item } = await reached(
      'quests',
      q => q.id === id && (q.completedOccurrences ?? []).length === 1
    );
    expect(item.status).not.toBe('completed');
  });

  it('time logged, a veto, an appreciation, then the task deleted', async () => {
    const bo = as(BO);
    const made = await bo.ok('task_create', { title: 'Paint', persist: true });
    const id = String(made.task?.id ?? made.id ?? made.quest?.id);
    await reached('quests', q => q.id === id);
    await bo.ok('task_log_time', { taskId: id, hours: 1.5 });
    await reached(
      'quests',
      q => q.id === id && q.timeTracking?.[bo.id] === 1.5
    );
    await bo.ok('task_toggle_stop', { taskId: id });
    await reached(
      'quests',
      q => q.id === id && (q.stoppers ?? []).length === 1
    );
    await bo.ok('appreciation_create', { to: 'Ada', reason: 'the ladder' });
    await reached('appreciations', a => a.reason === 'the ladder');
    await bo.ok('task_delete', { taskId: id });
    const until = Date.now() + 4000;
    for (;;) {
      const live = onRelay('quests').filter(
        e => tag(e, 'd') === `${holon}/quests/${id}`
      );
      const newest = live.sort((a, b) => b.created_at - a.created_at)[0];
      if (newest && /"_deleted"|"deleted"/.test(newest.content)) break;
      if (!newest) break;
      if (Date.now() > until)
        throw new Error(
          `the delete did not reach the relay: ${newest.content}`
        );
      await new Promise(r => setTimeout(r, 40));
    }
  });

  it("a vote is signed by the member's own key, an admin's word by theirs", async () => {
    const bo = as(BO);
    const ada = as(ADA);
    const vote = await bo.ok('governance_vote_record', {
      proposal: 'p1',
      choice: 'yes',
    });
    expect(vote.pubkey).toBe(bo.id);
    const cast = await reached('governance_votes', v => v.proposal === 'p1');
    expect(cast.event.kind).toBe(1808);
    expect(cast.event.pubkey).toBe(bo.id);
    expect(cast.item.onBehalfOf).toBeUndefined();
    const word = await ada.ok('governance_vote_verdict', {
      voteId: vote.id,
      verdict: 'attest',
    });
    expect(word.pubkey).toBe(ada.id);
    const state = await bo.ok('governance_votes_state', { proposal: 'p1' });
    expect(JSON.stringify(state)).toContain(bo.id);
  });

  it('the moon, and the settings an admin patches', async () => {
    const bo = as(BO);
    const moon = await bo.ok('lunation_now');
    expect(JSON.stringify(moon)).toMatch(/phase|day/i);
    const ada = as(ADA);
    await ada.ok('settings_patch', {
      patch: JSON.stringify({ timezone: 'Europe/Rome' }),
    });
    await reached('settings', x => x.timezone === 'Europe/Rome');
    const refused = await bo.call('settings_patch', {
      patch: JSON.stringify({ timezone: 'UTC' }),
    });
    expect(refused.content).toMatch(/reserved to the group's admins/);
  });
});

describe('what only an admin may do', () => {
  it('refuses a member, whatever the model was shown', async () => {
    const bo = as(BO);
    for (const [name, input] of [
      ['settings_save', { settings: '{}' }],
      ['holon_join_decline', { pubkey: HEX(9) }],
      ['holon_join_approve', { pubkey: HEX(9) }],
      ['protocol_policy_set', { lens: 'flow_claims', quorum: 2 }],
    ] as const) {
      const res = await bo.call(name, input);
      expect(res.isError, name).toBe(true);
      expect(res.content, name).toMatch(/reserved to the group's admins/);
    }
  });

  it('a member cannot act in another holon, or as another member', async () => {
    const bo = as(BO);
    const other = await bo.call('task_create', {
      holon: 'holon_elsewhere',
      title: 'x',
      persist: true,
    });
    expect(other.content).toMatch(/only act on its own holon/);
    const forged = await bo.call('user_values_add', {
      userId: keys.memberPubkey(ADA.id),
      values: ['obedience'],
    });
    expect(forged.content).toMatch(/members act for themselves/);
  });

  it('an admin seats a key that asked to join from a board', async () => {
    const ada = as(ADA);
    const outsider = HEX(5);
    await ada.ok('holon_join_approve', { pubkey: outsider, name: 'Cy' });
    const members = await ada.ok('holon_members');
    expect(JSON.stringify(members)).toContain(outsider);
    expect(
      onRelay('_members').some(e =>
        String(tag(e, 'd')).includes(`add:${outsider}`)
      )
    ).toBe(true);
  });
});
