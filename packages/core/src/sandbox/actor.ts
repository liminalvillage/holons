// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Who an action is done by. A chat bot signs every write with its own key,
// so the record has to say which member asked: tools default the acting
// person to the member the bot resolved (their derived pubkey), and a few
// tools let the caller NAME the person — who completed a task, who votes or
// claims, whose RSVP, whose booking. A member may name only themself there;
// naming someone else is reserved to holon admins (the group's admins).
// Where the protocol records delegation (`onBehalfOf` on claims, gives and
// votes, signed by the holon key), it is set to the party, so the log shows
// the bot acted for that member.

/** The acting member: derived pubkey and whether they are a holon admin. */
export interface AttributedActor {
  id: string;
  isAdmin: boolean;
}

/** How a field names a person. */
type FieldKind =
  /** A member id string. */
  | 'id'
  /** A JSON-encoded `{ id, … }` (string). */
  | 'json'
  /** An object `{ id, … }`. */
  | 'object'
  /** A boolean switch meaning "for someone else". */
  | 'switch';

interface ActorRule {
  tool: RegExp;
  field: string;
  kind: FieldKind;
  /** Fill the actor's own id when the field is absent. */
  fill?: boolean;
}

/**
 * Completion, approval, voting, claiming, booking and own-profile actions
 * whose acting person a caller can name. Reads (a balance, a score) and records that name
 * other people as their subject (an expense split, a task's participants)
 * are deliberately absent.
 */
const ACTOR_RULES: readonly ActorRule[] = [
  { tool: /^task_complete$/, field: 'completerId', kind: 'id', fill: true },
  { tool: /^task_(add|toggle)_appreciation$/, field: 'user', kind: 'object' },
  { tool: /^task_remove_appreciation$/, field: 'userId', kind: 'id', fill: true },
  { tool: /^(flow_claim_record|flow_transfer_record|governance_vote_record)$/, field: 'party', kind: 'id', fill: true },
  { tool: /^calendar_rsvp_toggle$/, field: 'userId', kind: 'id', fill: true },
  { tool: /^role_toggle_participant$/, field: 'participant', kind: 'json' },
  { tool: /^(library_borrow|library_return|library_set_value|library_item_add)$/, field: 'actor', kind: 'json' },
  { tool: /^library_borrow$/, field: 'borrower', kind: 'json' },
  { tool: /^user_profile_save$/, field: 'profile', kind: 'json' },
  { tool: /^user_(values|needs)_add$/, field: 'userId', kind: 'id', fill: true },
  { tool: /^user_remove$/, field: 'userId', kind: 'id', fill: true },
  { tool: /^library_return$/, field: 'onBehalf', kind: 'switch' },
  { tool: /^stock_(item_upsert|record|reorder_to_shopping|transfer)$/, field: 'actor', kind: 'json' },
];

/** Tools whose `onBehalfOf` is forced to the party (delegated, signed by the holon key). */
const DELEGATED = /^(flow_claim_record|flow_transfer_record|governance_vote_record)$/;

function personId(value: unknown, kind: FieldKind): string | null | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (kind === 'id') return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : null;
  let obj: unknown = value;
  if (kind === 'json') {
    if (typeof value !== 'string') return null;
    try {
      obj = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const id = (obj as { id?: unknown }).id;
  if (id === undefined || id === null || id === '') return null;
  return String(id).trim();
}

function schemaHas(schema: Record<string, unknown> | undefined, field: string): boolean {
  const props = schema?.properties;
  return Boolean(props && typeof props === 'object' && field in (props as object));
}

export type AttributedCall = { ok: true; input: Record<string, unknown> } | { ok: false; error: string };

/**
 * Check and fill the acting person of one call. A member naming anyone but
 * themself is refused (never rewritten); an absent person is filled with the
 * member where the tool would otherwise fall back to some default; `onBehalfOf`
 * on delegated protocol records is set to the party.
 */
export function attributeToolCall(
  tool: { name: string; inputSchema?: Record<string, unknown> },
  input: Record<string, unknown>,
  actor: AttributedActor,
): AttributedCall {
  const me = String(actor.id ?? '').trim();
  const args: Record<string, unknown> = { ...input };
  if (!me) return { ok: true, input: args };
  for (const rule of ACTOR_RULES) {
    if (!rule.tool.test(tool.name)) continue;
    const value = args[rule.field];
    if (rule.kind === 'switch') {
      if (value === true && !actor.isAdmin) {
        return { ok: false, error: 'only a group admin can do this for someone else' };
      }
      continue;
    }
    const who = personId(value, rule.kind);
    if (who === null) return { ok: false, error: `"${rule.field}" must name a member` };
    if (who === undefined) {
      if (rule.fill && schemaHas(tool.inputSchema, rule.field)) args[rule.field] = me;
      continue;
    }
    if (who.toLowerCase() !== me.toLowerCase() && !actor.isAdmin) {
      return { ok: false, error: 'only a group admin can name someone else for this — members act for themselves' };
    }
  }
  if (DELEGATED.test(tool.name)) {
    const party = args.party;
    if (args.onBehalfOf !== undefined && args.onBehalfOf !== null && args.onBehalfOf !== '' && String(args.onBehalfOf) !== String(party)) {
      return { ok: false, error: '"onBehalfOf" must be the party itself' };
    }
    if (party !== undefined && schemaHas(tool.inputSchema, 'onBehalfOf')) args.onBehalfOf = String(party);
  }
  return { ok: true, input: args };
}
