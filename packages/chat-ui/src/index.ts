// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * @holons/chat-ui — what every group-chat bot (WhatsApp, Signal) shares and
 * no transport owns: the group sandbox orchestration (commands, binding,
 * roster sync), the sandboxed agent turn, per-group history, voice-note
 * transcription, and the image reply model. Process plumbing (holosphere,
 * logger) is in `@holons/chat-ui/runtime`. Domain rules stay in
 * `@holons/core` (sandbox, media); transports stay in their own packages.
 */
export {
  SandboxAgent,
  SYSTEM_PROMPT,
  localIso,
  systemPrompt,
  contextLines,
  WORDLESS_REPLY_TEXT,
  BARE_MENTION_REPLY,
  BARE_MENTION_TEXT,
  type InboundAudio,
  type InboundDocument,
  type InboundPicture,
  type QuotedContext,
  type CommandInput,
  type ReplyInput,
  type SandboxAgentDeps,
} from './agent.js';
export { formatCommandResult } from './command.js';
export {
  GroupHistories,
  HISTORY_TTL_MS,
  type GroupHistoriesOptions,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_MESSAGES,
  MAX_MESSAGE_CHARS,
} from './history.js';
export {
  createSandboxSession,
  type BoardOptions,
  type SandboxSession,
} from './sandbox.js';
export {
  createInProcessToolSource,
  type ToolCallOutcome,
  type HeardInChat,
  type ToolSource,
} from './toolSource.js';
export {
  convertToOgg,
  createTranscriber,
  needsConversion,
  transcriberFor,
  whisperMime,
  type FfmpegRunner,
  type SttCall,
  type Transcriber,
  type TranscriberOptions,
} from './voice.js';
export { chatKeys, type ChatKeys } from './keys.js';
export {
  RecentChatter,
  type RecentMessage,
  type RecentChatterOptions,
} from './recent.js';
export type { HoloStore, Log, SandboxActor } from './types.js';
export {
  HolosphereChatBindings,
  PERSONAL_HOLONS_LENS,
  type ChatBindingStore,
} from './bindings.js';
export {
  ChatSandbox,
  isDirectCommand,
  isOperatorCommand,
  privateChatId,
  isLinkCodeCommand,
  isLoginCommand,
  parseLoginAnswer,
  LOGIN_ANSWER_WINDOW_MS,
  leavers,
  type ChatAgent,
  type DirectTurn,
  type PrivateTurn,
  type ChatSandboxDeps,
  type GroupTurn,
  type KnownChat,
} from './chatSandbox.js';
export { isDirectMessageAllowed, shouldRespondInGroup } from './gating.js';
export {
  ADDRESS_JUDGE_MODEL,
  ANSWER_WINDOW_MS,
  FOLLOW_WINDOW_MS,
  GroupAttention,
  assistantNames,
  chatAttention,
  claudeAddressJudge,
  judgePrompt,
  namesAssistant,
  type AddressJudge,
  type AddressQuestion,
  type Attention,
  type GroupAttentionOptions,
} from './addressing.js';
export {
  createPremiumGate,
  premiumLinks,
  premiumStartParam,
  type PremiumGate,
  type PremiumGateOptions,
} from './premium.js';
export {
  MembershipSync,
  coreMembershipOps,
  type MembershipOps,
  type MembershipOptions,
} from './membership.js';
export {
  MIN_START_LOOKBACK_MS,
  PROACTIVE_HISTORY_PROMPT,
  PROACTIVE_INTERVAL_MS,
  ProactiveRunner,
  coreProactiveOps,
  type ApplicantInfo,
  type ProactiveOps,
  type ProactiveRunnerOptions,
  type TickReport,
} from './proactive.js';

export {
  MAX_REPLY_IMAGES,
  textReply,
  type ChatReply,
  type ReplyImage,
  type ResolvedImage,
} from './media/reply.js';
export { TurnMedia, type TurnMediaOptions } from './media/turnMedia.js';
export {
  BOARD_TOOLS,
  SEND_CALENDAR,
  SEND_ROLES,
  SEND_TASK_BOARD,
  isBoardTool,
  runBoardTool,
  type BoardContext,
} from './media/boardTools.js';
export {
  calendarSvg,
  formatWhen,
  rolesSvg,
  svgToPng,
  taskBoardSvg,
} from './render/boards.js';
export {
  ATTACH_PICTURE,
  CHAT_UI_TOOLS,
  MAX_QR_TEXT,
  SEND_QR_CODE,
  attachPictureTool,
  isChatUiTool,
  renderQrPng,
  runChatUiTool,
  sendQrCodeTool,
} from './media/uiTools.js';
export {
  resolveReply,
  resolveReplyImage,
  type MediaFetchOptions,
  type ResolveOutcome,
} from './media/resolve.js';
export {
  MAX_VISION_BYTES,
  MAX_VISION_IMAGES,
  promptImage,
  receivedPicture,
  viewable,
} from './media/vision.js';
export {
  ACK_EMOJI,
  LOOKING_EMOJI,
  TurnMark,
  parseAck,
  type Ack,
  type React,
  type TurnMarkOptions,
} from './reactions.js';
export {
  hostInboundAudio,
  hostInboundDocument,
  hostInboundImage,
  type HostImageOptions,
  type HostOutcome,
} from './media/inbound.js';
