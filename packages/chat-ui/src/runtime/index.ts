// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * @holons/chat-ui/runtime — process plumbing every chat bot needs: the
 * HoloSphere instance from the one core factory with a persistent key, a
 * logger, and global error handlers. A separate entry so importing the UI
 * (or its tests) does not load holosphere or winston.
 */
export { createBotHoloSphere, type BotHoloSphere } from './holosphere.js';
export { getOrCreateKey, loadKey, saveKey } from './keyStorage.js';
export { createLog } from './logger.js';
export { errorMessage, setupGlobalErrorHandlers } from './errorHandler.js';
export { loadChatConfig, parseIdList, type ChatConfig } from './chatConfig.js';
export { createBotPremiumGate } from './premium.js';

/** Read a boolean env flag (`0/false/no/off` = false; empty = fallback). */
export function envFlag(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  return !/^(0|false|no|off)$/i.test(raw.trim());
}
