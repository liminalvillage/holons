// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Tool scoping for a chat sandbox. A chat (a WhatsApp group, say) is bound
// to exactly one holon; the agent answering in that chat may only touch that
// holon. These rules decide, from a tool's name and input schema alone,
// whether the tool is usable in a sandbox at all, who may call it, and how a
// call's input is pinned to the bound holon. Transport-neutral: any UI that
// runs an agent per chat applies the same rules.

import { attributeToolCall } from './actor.js';

/** A tool as the agent sees it: name, description, JSON Schema input. */
export interface SandboxTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** The input fields through which a tool names its holon. */
export const HOLON_PARAMS = ['holon', 'holonId'] as const;
export type HolonParam = (typeof HOLON_PARAMS)[number];

/** Who may call a tool inside a sandbox. */
export type SandboxAccess = 'member' | 'admin' | 'denied';

export interface SandboxToolClass {
  access: SandboxAccess;
  /** The input fields that name the holon, forced to the bound holon. */
  holonParams: HolonParam[];
  /** Why the tool is denied (for logs and the model). */
  reason?: string;
}

/**
 * Tools that reach beyond one holon or bypass the domain rules, denied by
 * name: federation and cross-holon links, global/hex-wide reads and
 * publishing, discovery of other holons, holon lifecycle and seating
 * (membership is the chat's roster, synced by the UI), the Telegram link
 * flow, raw lens writes and the generic command dispatcher. Answering a
 * join request is not here: whoever asks from a board is not in the chat,
 * so the roster cannot seat them (see ADMIN_NAMES).
 */
const DENIED_NAMES: ReadonlyArray<RegExp> = [
  /^federation_/,
  /^holon_telegram_/,
  /^global_/,
  /^protocol_partner_/,
  /^holon_(create|apply|leave|member_add|member_remove|remember|list|list_mine|search)$/,
  /^lens_(put|delete)$/,
  /^tasks_save$/,
  /^command_execute$/,
  /_at_hex$/,
  /^(offer_publish|need_publish_from_shopping_item|announcement_federation_targets)$/,
  /^(task_share|task_unshare|privacy_share|privacy_unshare)$/,
  /^(market_match|allocation_cascade)$/,
];

/**
 * Tools that change how the holon itself works (settings, roles, DNA,
 * scoring equation, policies, privacy, treasury, sync switches) or that
 * judge and move value (claim/vote verdicts, mints, payouts): only a chat
 * admin — who is a holon admin by the roster rule — may call them. This tier
 * matters because a chat bot signs every write with its own (admin) key, so
 * the protocol's role checks see the bot, not the person asking.
 */
const ADMIN_NAMES: ReadonlyArray<RegExp> = [
  /^settings_save$/,
  /^role_(create|update|remove|clear)$/,
  /^dna_(gene_put|gene_remove|reorder)$/,
  /^equation_save$/,
  /^onboarding_(config_save|confirm)$/,
  // Setting a policy is an admin's word whatever it governs — including the
  // policies of tools an extension adds (see `HOLONS_TOOL_EXTENSIONS`).
  /_policy_set$/,
  /^privacy_(lock|unlock)$/,
  /^pot_(token_add|token_remove|treasury_set|record_set|rights_sign_record)$/,
  /^allocation_save$/,
  /^holon_join_(requests|approve|decline)$/,
  /^(flow_claim_verdict|governance_vote_verdict|flow_mint_record|flow_payout_record|pot_rights_cut)$/,
  /^(need_sync_shopping|offer_sync_surplus)$/,
  /^settings_patch$/,
];

/** Input fields that would point a call at some other holon. */
const CROSS_HOLON_FIELD = /holon|^(with|targets?|partners?|peers?|parent|children|child)$/i;

/**
 * Optional switches that would carry a record beyond the holon (to partner
 * holons, onto the public hex map). The tool stays usable inside the holon:
 * the switch is hidden from the model and a call that sets it is refused.
 */
const OUTWARD_FIELD = /^(toPartners|toHex|upcastLevels)$/;

/**
 * The same, for one tool: a field that reaches other holons on a tool whose
 * other fields stay inside this one. A policy's pinned partners are another
 * holon's word; its quorum and conflict rule are this holon's own.
 */
const OUTWARD_BY_TOOL: ReadonlyArray<{ tool: RegExp; field: RegExp }> = [{ tool: /^protocol_policy_set$/, field: /^partners$/ }];

function isOutward(toolName: string, field: string): boolean {
  return OUTWARD_FIELD.test(field) || OUTWARD_BY_TOOL.some((o) => o.tool.test(toolName) && o.field.test(field));
}

/**
 * Self-declared privilege flags. The server knows whether the caller is an
 * admin; the model never gets to say so.
 */
const PRIVILEGE_FIELD = /^(isAdmin|isAmbassador)$/;

function properties(schema: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const props = schema?.properties;
  return props && typeof props === 'object' ? (props as Record<string, Record<string, unknown>>) : {};
}

function isStringish(prop: Record<string, unknown> | undefined): boolean {
  if (!prop) return false;
  const t = prop.type;
  const types = Array.isArray(t) ? t : [t];
  // Untyped (anyOf/oneOf/unknown) counts as stringish: refuse when in doubt.
  if (t === undefined) return true;
  return types.includes('string') || types.includes('array') || types.includes('object');
}

/** Classify one tool for use inside a sandbox. Pure. */
export function classifySandboxTool(tool: SandboxTool): SandboxToolClass {
  const name = String(tool?.name ?? '');
  if (!name) return { access: 'denied', holonParams: [], reason: 'unnamed tool' };
  if (DENIED_NAMES.some((re) => re.test(name))) {
    return { access: 'denied', holonParams: [], reason: 'reaches beyond this holon' };
  }
  const props = properties(tool.inputSchema);
  const holonParams = HOLON_PARAMS.filter((f) => f in props);
  if (!holonParams.length) {
    // A tool that names no holon cannot be pinned to one.
    return { access: 'denied', holonParams: [], reason: 'not scoped to a holon' };
  }
  for (const [field, prop] of Object.entries(props)) {
    if ((holonParams as string[]).includes(field)) continue;
    if (isOutward(name, field) || PRIVILEGE_FIELD.test(field)) continue;
    if (CROSS_HOLON_FIELD.test(field) && isStringish(prop)) {
      return { access: 'denied', holonParams, reason: `field "${field}" can target another holon` };
    }
  }
  const access: SandboxAccess = ADMIN_NAMES.some((re) => re.test(name)) ? 'admin' : 'member';
  return { access, holonParams };
}

export interface SandboxActor {
  /** The caller is an admin of the chat (and so of its holon). */
  isAdmin: boolean;
  /**
   * The caller's member key. When given, the acting person a call names is
   * checked and filled (`attributeToolCall`): members act for themselves.
   */
  id?: string;
}

/**
 * The tools a sandbox exposes to its agent, as the agent should see them:
 * denied tools dropped, admin tools dropped for non-admins, and the holon
 * field removed from each schema — the server fills it in, so the model is
 * never invited to choose a holon.
 */
export function sandboxTools<T extends SandboxTool>(tools: T[], actor: SandboxActor): T[] {
  const out: T[] = [];
  for (const tool of tools) {
    const cls = classifySandboxTool(tool);
    if (cls.access === 'denied') continue;
    if (cls.access === 'admin' && !actor.isAdmin) continue;
    const hidden = [...cls.holonParams, ...Object.keys(properties(tool.inputSchema)).filter((f) => isOutward(tool.name, f) || PRIVILEGE_FIELD.test(f))];
    out.push({ ...tool, inputSchema: withoutFields(tool.inputSchema, hidden) });
  }
  return out;
}

function withoutFields(schema: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const props = { ...properties(schema) };
  for (const f of fields) delete props[f];
  const next: Record<string, unknown> = { ...schema, properties: props };
  if (Array.isArray(schema.required)) {
    const required = (schema.required as unknown[]).filter((r) => !fields.includes(String(r)));
    if (required.length) next.required = required;
    else delete next.required;
  }
  return next;
}

export type ScopedCall =
  | { ok: true; input: Record<string, unknown> }
  | { ok: false; error: string };

/**
 * Pin one tool call to the sandbox's holon, server-side. The holon field is
 * forced to `holonId`; a call that names any other holon — in the holon
 * field or in any other holon-ish field — is refused, never rewritten, so a
 * prompt-injected "do it in holon X" fails loudly. Denied tools and admin
 * tools called by a non-admin are refused too, whatever the model was shown. Outward switches (to partners, to the hex
 * map) are refused when set; privilege flags are overwritten with what the
 * server knows about the caller.
 */
export function scopeToolCall(
  tool: SandboxTool | undefined,
  input: Record<string, unknown> | null | undefined,
  holonId: string,
  actor: SandboxActor,
): ScopedCall {
  const holon = String(holonId ?? '').trim();
  if (!holon || holon.includes('/')) return { ok: false, error: 'this chat is not bound to a holon' };
  if (!tool) return { ok: false, error: 'unknown tool' };
  const cls = classifySandboxTool(tool);
  if (cls.access === 'denied') {
    return { ok: false, error: `"${tool.name}" is not available in this group (${cls.reason})` };
  }
  if (cls.access === 'admin' && !actor.isAdmin) {
    return { ok: false, error: `"${tool.name}" is reserved to the group's admins` };
  }
  const args: Record<string, unknown> = { ...(input ?? {}) };
  for (const [field, value] of Object.entries(args)) {
    if (value === undefined || value === null || value === '') continue;
    if ((cls.holonParams as string[]).includes(field)) {
      if (String(value).trim() !== holon) {
        return { ok: false, error: 'this group can only act on its own holon' };
      }
      continue;
    }
    if (PRIVILEGE_FIELD.test(field)) continue; // overwritten below
    if (isOutward(tool.name, field)) {
      if (value === false || value === 0) continue;
      return { ok: false, error: `"${field}" would carry this outside the group's holon` };
    }
    if (CROSS_HOLON_FIELD.test(field) && typeof value !== 'number' && typeof value !== 'boolean') {
      return { ok: false, error: `field "${field}" cannot point outside this group's holon` };
    }
  }
  // Every holon field is pinned (an optional one too: a tool that falls back
  // to some default holon when it is absent must never get the chance).
  for (const f of cls.holonParams) args[f] = holon;
  for (const f of Object.keys(properties(tool.inputSchema))) if (PRIVILEGE_FIELD.test(f)) args[f] = actor.isAdmin;
  for (const f of Object.keys(args)) if (PRIVILEGE_FIELD.test(f) && !(f in properties(tool.inputSchema))) delete args[f];
  if (actor.id) return attributeToolCall(tool, args, { id: actor.id, isAdmin: actor.isAdmin });
  return { ok: true, input: args };
}
