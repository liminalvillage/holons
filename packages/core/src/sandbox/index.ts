// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/sandbox — public API.
//
// A chat (a WhatsApp group, …) bound to exactly one holon, as a sandbox: the
// binding record and who may (re)bind it, the chat roster as holon
// membership, and the scoping that pins every agent tool call to the bound
// holon. Pure rules; UIs bring the transport, the store and the agent.

export {
  CHAT_BINDINGS_LENS,
  bindingNamespace,
  canLinkHolon,
  chatBindingId,
  holonNameForChat,
  isBindableHolonId,
  isChatBinding,
  makeChatBinding,
  type BindingMode,
  type ChatBinding,
  type LinkRefusal,
} from './binding.js';

export {
  desiredRoster,
  findParticipant,
  planKeyMigration,
  rosterRole,
  rosterSyncOptions,
  type ChatParticipant,
  type KeyMigration,
} from './roster.js';

export {
  DAY_MS,
  DEFAULT_AUTO_FOUND_PER_DAY,
  autoFoundDecision,
  foundedSince,
  parseInviteMode,
  shouldAcceptInvite,
  type AutoFoundPolicy,
  type FoundRefusal,
  type InviteMode,
} from './founding.js';

export {
  LINK_CODES_LENS,
  LINK_CODES_NAMESPACE,
  LINK_CODE_TTL_MS,
  PERSON_BINDINGS_LENS,
  TELEGRAM_PROVIDER,
  canIssueLinkCode,
  findLinkCode,
  generateLinkCode,
  isLinkCodeRecord,
  issueLinkCode,
  linkCodeId,
  looksLikeLinkCode,
  markLinkCodeUsed,
  normalizeLinkCode,
  personOfAccount,
  planHolonLink,
  redeemHolonLink,
  storeLinkCode,
  type HolonLinkResult,
  type IssueRefusal,
  type LinkAccount,
  type LinkCodeDB,
  type LinkCodeRecord,
  type LinkCodeScope,
  type LinkCodeSource,
  type LinkPresence,
  type RedeemRefusal,
} from './linkCode.js';

export {
  COMMAND_ALIASES,
  commandList,
  commandName,
  commandUsage,
  parseToolCommand,
  resolveCommandTool,
  splitCommand,
  tokenize,
  type ParsedCommand,
} from './command.js';

export { attributeToolCall, type AttributedActor, type AttributedCall } from './actor.js';

export {
  boardWhen,
  calendarBoard,
  personName,
  rolesBoard,
  taskBoard,
  type BoardClock,
  type BoardPerson,
  type EventRow,
  type RoleRow,
  type TaskRow,
} from './boards.js';

export {
  HOLON_PARAMS,
  classifySandboxTool,
  sandboxTools,
  scopeToolCall,
  type HolonParam,
  type SandboxAccess,
  type SandboxActor,
  type SandboxTool,
  type SandboxToolClass,
  type ScopedCall,
} from './tools.js';
