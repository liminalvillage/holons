// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Tool annotations for every tool this server registers: a human `title`, and
// whether the tool only reads (`readOnlyHint`) or may change or delete what is
// there (`destructiveHint`). Clients use them to decide when to ask the user
// before a call, and the Claude Connectors Directory requires both on every
// tool. They are derived here from the tool's name, in one place, so a domain
// file only registers its tool; `annotationsFor` throws for a name it cannot
// classify, and the test registers every tool through it, so a new tool
// cannot ship unannotated.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';

export type ToolEffect = 'read' | 'write' | 'destructive';

/**
 * Tools whose name does not say what they do, settled by hand. Read: they
 * compute or fetch and persist nothing. Write: they add a record and never
 * remove or overwrite one. Destructive: they can overwrite, remove, revoke or
 * run anything.
 */
export const EXCEPTIONS: Record<string, ToolEffect> = {
  // Pure helpers and computations over what is passed in or read.
  user_create_default_profile: 'read',
  checklist_build_object: 'read',
  checklist_migrate_legacy_type: 'read',
  shopping_checklist_create_empty: 'read',
  shopping_items_add_batch: 'read',
  expense_split_among_all: 'read',
  expense_add_participant: 'read',
  expense_toggle_participant: 'read',
  expense_remove_participant: 'read',
  library_detect_item_type: 'read',
  market_match: 'read',
  stock_moves: 'read',
  stock_shelf: 'read',
  stock_cell: 'read',
  allocation_cascade: 'read',
  protocol_partner_import: 'read',
  announcement_federation_targets: 'read',
  flow_wallet: 'read',
  protocol_log: 'read',
  lunation_now: 'read',
  dna_walk_steps: 'read',
  pot_rights_commitment: 'read',
  pot_collect_args: 'read',
  calendar_rsvp_is_attending: 'read',
  federation_requests: 'read',
  holon_join_requests: 'read',
  holon_members: 'read',
  holon_telegram_links: 'read',
  privacy_audience: 'read',
  privacy_of: 'read',
  reminder_due: 'read',
  shift_mine: 'read',
  // Named like reads, but they write.
  user_profile_get: 'write', // creates a default profile when there is none
  user_profile_ensure: 'write',
  onboarding_confirm: 'write',
  holon_telegram_link_offer: 'write',
  pot_rights_cut: 'write', // appends to the rights log with publish=true
  // Additive, though the verb could suggest otherwise.
  shift_take: 'write',
  library_borrow: 'write',
  library_return: 'write',
  need_respond: 'write',
  need_claim: 'write',
  need_handoff_confirm: 'write',
  holon_apply: 'write',
  holon_join_approve: 'write',
  offer_accept_match: 'write',
  // Can remove, overwrite, revoke, or run any command.
  command_execute: 'destructive',
  task_assign: 'destructive', // unassign: true removes
  task_log_time: 'destructive', // negative hours remove logged time
  pot_payout_address: 'destructive', // address "" clears it
  holon_remember: 'destructive', // or forget
  federation_request_answer: 'destructive', // accepting an unlink drops the link
  need_close: 'destructive',
  shift_drop: 'destructive',
  holon_join_decline: 'destructive',
};

/** Words in a name that mark a tool as only reading. */
const READ_WORDS = new Set([
  'get', 'list', 'info', 'search', 'state', 'stats', 'balance', 'balances', 'matrix', 'breakdown',
  'status', 'load', 'parse', 'normalize', 'coerce', 'compute', 'calculate', 'feed', 'hex', 'snapshot',
]);

/** Words that mark a tool as able to overwrite, remove or revoke. */
const DESTRUCTIVE_WORDS = new Set([
  'delete', 'remove', 'clear', 'unshare', 'withdraw', 'unlink', 'leave', 'lock', 'unlock', 'toggle',
  'update', 'edit', 'patch', 'save', 'set', 'put', 'upsert', 'reorder', 'sync',
]);

/** Words that mark a tool as adding a record. */
const WRITE_WORDS = new Set(['create', 'add', 'record', 'publish', 'append', 'share', 'transfer', 'verdict', 'complete']);

/** What a tool does to the holon, from its name. Throws for a name it cannot place. */
export function toolEffect(name: string): ToolEffect {
  return EXCEPTIONS[name] ?? effectFromWords(name);
}

/** The effect the name's words give, ignoring EXCEPTIONS. */
export function effectFromWords(name: string): ToolEffect {
  const words = name.split('_');
  if (words.some((w) => DESTRUCTIVE_WORDS.has(w))) return 'destructive';
  if (words[0] === 'score' || words[0] === 'settings' && words.includes('get')) return 'read';
  if (words.some((w) => WRITE_WORDS.has(w))) return 'write';
  if (words.some((w) => READ_WORDS.has(w))) return 'read';
  throw new Error(`annotations: no effect known for tool "${name}"; add it to EXCEPTIONS in annotations.ts`);
}

/** Verbs that lead a title ("task_create" → "Create task"); `record` only when no other verb is there. */
const VERBS = new Set([
  'get', 'list', 'search', 'load', 'parse', 'normalize', 'coerce', 'compute', 'calculate', 'migrate', 'build',
  'detect', 'delete', 'remove', 'clear', 'unshare', 'withdraw', 'unlink', 'leave', 'lock', 'unlock', 'toggle',
  'update', 'edit', 'patch', 'save', 'set', 'put', 'upsert', 'reorder', 'sync', 'create', 'add', 'publish',
  'share', 'transfer', 'complete', 'execute', 'borrow', 'return', 'respond', 'claim', 'close', 'confirm',
  'apply', 'approve', 'decline', 'take', 'drop', 'cut', 'answer', 'accept', 'remember', 'assign', 'match',
  'import', 'ensure', 'walk', 'read',
]);

/** Titles the name cannot give. */
const TITLES: Record<string, string> = {
  flow_claim_record: 'Record a fund claim',
  flow_claim_verdict: 'Judge a fund claim',
  flow_transfer_record: 'Record a fund transfer',
  governance_vote_verdict: 'Judge a governance vote',
  pot_rights_sign_record: 'Record a Pot rights signature',
  library_borrow_accounting_record: 'Record library borrow accounting',
  library_return_accounting_record: 'Record library return accounting',
  holon_telegram_link_offer: 'Offer a Telegram link',
  task_log_time: 'Log time on task',
  pot_payout_address: 'Read or set payout address',
  holon_remember: 'Remember or forget holon',
  holon_list_mine: 'List my holons',
  shift_mine: 'My shifts',
  lunation_now: 'Moon phase now',
  privacy_of: 'Private scopes of holon',
  calendar_rsvp_is_attending: 'Is attending event',
  score_aggregator_to_aggregates: 'Convert to score aggregates',
};

const ACRONYMS: Record<string, string> = { dna: 'DNA', rsvp: 'RSVP', ical: 'iCal', hex: 'hex', id: 'ID' };

/** A short human title from a tool name: its verb first, the rest in order. */
export function toolTitle(name: string): string {
  if (TITLES[name]) return TITLES[name];
  const words = name.split('_').map((w) => ACRONYMS[w] ?? w);
  let at = words.findIndex((w, i) => i > 0 && VERBS.has(w));
  if (at < 0) at = words.findIndex((w, i) => i > 0 && w === 'record');
  const ordered = at > 0 ? [words[at], ...words.slice(0, at), ...words.slice(at + 1)] : words;
  const title = ordered.join(' ');
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/** The annotations a tool is registered with. */
export function annotationsFor(name: string): { title: string; annotations: ToolAnnotations } {
  let cached = memo.get(name);
  if (!cached) memo.set(name, (cached = computeAnnotations(name)));
  return cached;
}

const memo = new Map<string, { title: string; annotations: ToolAnnotations }>();

function computeAnnotations(name: string): { title: string; annotations: ToolAnnotations } {
  const effect = toolEffect(name);
  const title = toolTitle(name);
  return {
    title,
    annotations:
      effect === 'read'
        ? { title, readOnlyHint: true, openWorldHint: false }
        : { title, readOnlyHint: false, destructiveHint: effect === 'destructive', openWorldHint: true },
  };
}

/**
 * Annotate every tool registered on `server` from now on, whichever of
 * `registerTool` or `tool` registers it. A title or annotation the tool sets
 * itself wins over the derived one.
 */
export function annotateTools(server: McpServer): void {
  const s = server as unknown as {
    registerTool: (...args: unknown[]) => unknown;
    tool: (...args: unknown[]) => unknown;
  };
  for (const method of ['registerTool', 'tool'] as const) {
    const original = s[method].bind(server);
    s[method] = (...args: unknown[]) => {
      const handle = original(...args) as {
        title?: string;
        annotations?: ToolAnnotations;
        update?: (u: { title?: string; annotations?: ToolAnnotations }) => void;
      } | undefined;
      const derived = annotationsFor(String(args[0]));
      handle?.update?.({
        title: handle.title ?? derived.title,
        annotations: { ...derived.annotations, ...(handle.annotations ?? {}) },
      });
      return handle;
    };
  }
}
