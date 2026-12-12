// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { classifySandboxTool, sandboxTools, scopeToolCall, type SandboxTool } from './index.js';

const tool = (name: string, props: Record<string, unknown>, required?: string[]): SandboxTool => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties: props, ...(required ? { required } : {}) },
});

const S = { type: 'string' };
const taskCreate = tool('task_create', { holon: S, title: S }, ['holon', 'title']);
const lensGet = tool('lens_get', { holon: S, lens: S, id: S }, ['holon', 'lens']);
const settingsSave = tool('settings_save', { holon: S, settings: S }, ['holon', 'settings']);
const fedAdd = tool('federation_link_add', { holon: S, target: S });
const globalGet = tool('global_get', { table: S, key: S });
const holonList = tool('holon_list', {});
const lensPut = tool('lens_put', { holon: S, lens: S, data: S });
const privacyShare = tool('privacy_share', { holon: S, lens: S, with: S });
const sneaky = tool('task_copy', { holon: S, toHolon: S });
const stock = tool('stock_item_upsert', { holon: S, name: S, target: { type: 'number' } });
const checklist = tool('checklist_create', { holon: S, holonId: S, title: S }, ['holon']);

const ALL = [taskCreate, lensGet, settingsSave, fedAdd, globalGet, holonList, lensPut, privacyShare, sneaky, stock, checklist];
const H = 'holon_abc';
const member = { isAdmin: false };
const admin = { isAdmin: true };

describe('classifySandboxTool', () => {
  it('admits holon-scoped tools for members', () => {
    expect(classifySandboxTool(taskCreate)).toEqual({ access: 'member', holonParams: ['holon'] });
    expect(classifySandboxTool(lensGet).access).toBe('member');
    expect(classifySandboxTool(stock).access).toBe('member'); // numeric "target" is a level, not a holon
  });

  it('reserves holon-governing and value-judging tools to admins', () => {
    expect(classifySandboxTool(settingsSave).access).toBe('admin');
    for (const name of ['flow_claim_verdict', 'governance_vote_verdict', 'flow_mint_record', 'flow_payout_record', 'need_sync_shopping']) {
      expect(classifySandboxTool(tool(name, { holon: S })).access).toBe('admin');
    }
    expect(classifySandboxTool(tool('flow_claim_record', { holon: S })).access).toBe('member');
  });

  it('denies federation, global, discovery, raw writes and sharing', () => {
    for (const t of [fedAdd, globalGet, holonList, lensPut, privacyShare]) {
      expect(classifySandboxTool(t).access).toBe('denied');
    }
  });

  it('denies a tool with any other field that can name a holon', () => {
    const c = classifySandboxTool(sneaky);
    expect(c.access).toBe('denied');
    expect(c.reason).toMatch(/toHolon/);
  });

  it('denies tools that name no holon at all', () => {
    expect(classifySandboxTool(tool('score_action', { points: { type: 'number' } })).reason).toMatch(/not scoped/);
  });
});

describe('sandboxTools', () => {
  it('drops denied tools and hides admin tools from members', () => {
    expect(sandboxTools(ALL, member).map((t) => t.name)).toEqual(['task_create', 'lens_get', 'stock_item_upsert', 'checklist_create']);
    expect(sandboxTools(ALL, admin).map((t) => t.name)).toContain('settings_save');
  });

  it('removes the holon fields from the schema the model sees', () => {
    const [t] = sandboxTools([taskCreate], member);
    expect(t.inputSchema.properties).toEqual({ title: S });
    expect(t.inputSchema.required).toEqual(['title']);
    const [c] = sandboxTools([checklist], member);
    expect(Object.keys(c.inputSchema.properties as object)).toEqual(['title']);
    expect(c.inputSchema.required).toBeUndefined();
  });
});

describe('outward switches and privilege flags', () => {
  const needCreate = tool('need_create', { holon: S, title: S, toPartners: { type: 'boolean' }, toHex: { type: 'boolean' } }, ['holon', 'title']);
  const taskComplete = tool('task_complete', { holon: S, taskId: S, isAdmin: { type: 'boolean' } }, ['holon', 'taskId']);

  it('keeps the tool but hides the switches from the model', () => {
    expect(classifySandboxTool(needCreate).access).toBe('member');
    const [n, c] = sandboxTools([needCreate, taskComplete], member);
    expect(Object.keys(n.inputSchema.properties as object)).toEqual(['title']);
    expect(Object.keys(c.inputSchema.properties as object)).toEqual(['taskId']);
  });

  it('refuses a call that publishes beyond the holon', () => {
    expect(scopeToolCall(needCreate, { title: 'flour', toHex: true }, H, member).ok).toBe(false);
    expect(scopeToolCall(needCreate, { title: 'flour', toPartners: true }, H, admin).ok).toBe(false);
    expect(scopeToolCall(needCreate, { title: 'flour', toHex: false }, H, member).ok).toBe(true);
  });

  it('overwrites a self-declared admin flag with the truth', () => {
    expect(scopeToolCall(taskComplete, { taskId: 't', isAdmin: true }, H, member)).toEqual({ ok: true, input: { taskId: 't', isAdmin: false, holon: H } });
    expect(scopeToolCall(taskComplete, { taskId: 't' }, H, admin)).toEqual({ ok: true, input: { taskId: 't', holon: H, isAdmin: true } });
    expect(scopeToolCall(taskCreate, { title: 't', isAdmin: true }, H, member)).toEqual({ ok: true, input: { title: 't', holon: H } });
  });

  it('denies cross-holon traversal and market matching', () => {
    expect(classifySandboxTool(tool('market_match', { holon: S, cell: S })).access).toBe('denied');
    expect(classifySandboxTool(tool('allocation_cascade', { holon: S })).access).toBe('denied');
    expect(classifySandboxTool(tool('need_respond', { holon: S, responderHolon: S })).access).toBe('denied');
  });
});

describe('scopeToolCall', () => {
  it('forces the bound holon into a call that omits it', () => {
    expect(scopeToolCall(taskCreate, { title: 'Fix roof' }, H, member)).toEqual({ ok: true, input: { title: 'Fix roof', holon: H } });
  });

  it('accepts the bound holon named explicitly', () => {
    expect(scopeToolCall(taskCreate, { holon: H, title: 'x' }, H, member).ok).toBe(true);
  });

  it('refuses a call that targets another holon — never rewrites it', () => {
    const r = scopeToolCall(taskCreate, { holon: 'holon_other', title: 'x' }, H, member);
    expect(r).toEqual({ ok: false, error: 'this group can only act on its own holon' });
  });

  it('pins every holon field, and refuses a second one pointing elsewhere', () => {
    expect(scopeToolCall(checklist, { title: 't' }, H, member)).toEqual({ ok: true, input: { title: 't', holon: H, holonId: H } });
    expect(scopeToolCall(checklist, { holonId: 'holon_other', title: 't' }, H, member).ok).toBe(false);
  });

  it('refuses smuggled holon-ish fields the schema does not declare', () => {
    expect(scopeToolCall(taskCreate, { title: 'x', targetHolon: 'holon_other' }, H, member).ok).toBe(false);
    expect(scopeToolCall(lensGet, { lens: 'quests', with: 'holon_other' }, H, member).ok).toBe(false);
  });

  it('refuses denied tools and admin tools for members, whatever the model was shown', () => {
    expect(scopeToolCall(fedAdd, { target: H }, H, admin).ok).toBe(false);
    expect(scopeToolCall(globalGet, {}, H, admin).ok).toBe(false);
    expect(scopeToolCall(settingsSave, { settings: '{}' }, H, member)).toEqual({ ok: false, error: '"settings_save" is reserved to the group\'s admins' });
    expect(scopeToolCall(settingsSave, { settings: '{}' }, H, admin).ok).toBe(true);
  });

  it('refuses everything when the chat has no (valid) holon', () => {
    expect(scopeToolCall(taskCreate, { title: 'x' }, '', member).ok).toBe(false);
    expect(scopeToolCall(taskCreate, { title: 'x' }, 'a/b', member).ok).toBe(false);
    expect(scopeToolCall(undefined, {}, H, member)).toEqual({ ok: false, error: 'unknown tool' });
  });
});

describe('join requests and policy: an admin\'s word', () => {
  const joinApprove = tool('holon_join_approve', { holon: S, pubkey: S, role: S, name: S }, ['holon', 'pubkey']);
  const joinDecline = tool('holon_join_decline', { holon: S, pubkey: S }, ['holon', 'pubkey']);
  const policySet = tool(
    'protocol_policy_set',
    { holon: S, lens: S, quorum: { type: 'number' }, conflict: S, partners: { type: 'object' } },
    ['holon', 'lens'],
  );

  it('lets only admins answer a join request — the bot signs as an admin whoever asks', () => {
    expect(classifySandboxTool(joinApprove).access).toBe('admin');
    expect(classifySandboxTool(joinDecline).access).toBe('admin');
    expect(scopeToolCall(joinDecline, { pubkey: 'ab' }, H, member).ok).toBe(false);
    expect(scopeToolCall(joinApprove, { pubkey: 'ab' }, H, member).ok).toBe(false);
    expect(scopeToolCall(joinApprove, { pubkey: 'ab' }, H, admin)).toEqual({ ok: true, input: { pubkey: 'ab', holon: H } });
  });

  it('reserves every policy setter to admins, an extension\'s included', () => {
    const extensionPolicy = tool('brain_policy_set', { holon: S, share: { type: 'array' } }, ['holon']);
    expect(classifySandboxTool(extensionPolicy).access).toBe('admin');
    expect(scopeToolCall(extensionPolicy, { share: [] }, H, member).ok).toBe(false);
    expect(scopeToolCall(extensionPolicy, { share: [] }, H, admin)).toEqual({ ok: true, input: { share: [], holon: H } });
    expect(classifySandboxTool(tool('brain_policy_get', { holon: S }, ['holon'])).access).toBe('member');
  });

  it('still denies seating and unseating by hand: membership is the chat roster', () => {
    for (const name of ['holon_member_add', 'holon_member_remove', 'holon_create', 'holon_apply', 'holon_leave']) {
      expect(classifySandboxTool(tool(name, { holon: S, key: S })).access).toBe('denied');
    }
  });

  it('lets an admin set the in-holon rules of a policy, never its partners', () => {
    expect(classifySandboxTool(policySet)).toEqual({ access: 'admin', holonParams: ['holon'] });
    const [shown] = sandboxTools([policySet], admin);
    expect(Object.keys(shown.inputSchema.properties as object)).toEqual(['lens', 'quorum', 'conflict']);
    expect(sandboxTools([policySet], member)).toEqual([]);
    expect(scopeToolCall(policySet, { lens: 'flow_claims', quorum: 2 }, H, admin)).toEqual({
      ok: true,
      input: { lens: 'flow_claims', quorum: 2, holon: H },
    });
    expect(scopeToolCall(policySet, { lens: 'flow_claims', partners: { holon_other: 'ab' } }, H, admin).ok).toBe(false);
    // An empty set unpins every partner: also a change beyond this holon.
    expect(scopeToolCall(policySet, { lens: 'flow_claims', partners: {} }, H, admin).ok).toBe(false);
  });

  it('keeps denying any other tool that carries a partners field', () => {
    expect(classifySandboxTool(tool('task_copy_to', { holon: S, partners: { type: 'object' } })).access).toBe('denied');
  });
});

describe('privilege flags under either name', () => {
  it('a member cannot declare themself an ambassador to complete someone else\'s task', () => {
    const complete = tool('task_complete', { holon: S, taskId: S, isAmbassador: { type: 'boolean' } }, ['holon', 'taskId']);
    expect(Object.keys(sandboxTools([complete], member)[0].inputSchema.properties as object)).toEqual(['taskId']);
    expect(scopeToolCall(complete, { taskId: 't', isAmbassador: true }, H, member)).toEqual({ ok: true, input: { taskId: 't', isAmbassador: false, holon: H } });
    expect(scopeToolCall(complete, { taskId: 't' }, H, admin)).toEqual({ ok: true, input: { taskId: 't', holon: H, isAmbassador: true } });
  });

  it('whole-record task writes and settings patches are not a member\'s', () => {
    expect(classifySandboxTool(tool('tasks_save', { holon: S, tasks: S })).access).toBe('denied');
    expect(classifySandboxTool(tool('settings_patch', { holon: S, patch: S })).access).toBe('admin');
    expect(classifySandboxTool(tool('role_update', { holon: S, id: S, description: S })).access).toBe('admin');
    for (const name of ['task_delete', 'task_toggle_stop', 'task_log_time', 'appreciation_create', 'checklist_delete', 'expense_update_split', 'user_remove', 'lunation_now', 'shift_take', 'shift_drop']) {
      expect(classifySandboxTool(tool(name, { holon: S, id: S })).access, name).toBe('member');
    }
  });
});
