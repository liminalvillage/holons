// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Structured logger for the WhatsApp UI (`@holons/chat-ui/runtime`'s, the
 * same shape as the Discord and Telegram bots' `log` helper).
 */
import { createLog } from '@holons/chat-ui/runtime';

export type { Log } from '@holons/chat-ui';

export const log = createLog();
