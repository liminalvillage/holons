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

export { desiredRoster, findParticipant, rosterRole, rosterSyncOptions, type ChatParticipant } from './roster.js';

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
