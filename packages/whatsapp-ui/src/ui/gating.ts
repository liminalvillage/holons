// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * When the bot speaks (pure). In a group it answers only when addressed —
 * @mentioned or replied to — unless WHATSAPP_REQUIRE_MENTION is off. In
 * direct messages it answers only its operators (WHATSAPP_ADMINS). These are
 * transport manners, not domain meaning, so they live here, not in core.
 */
import { idsOf } from '../transport/jid.js';
import type { ContextInfoLike } from '../transport/message.js';

export interface BotIdentity {
  /** The bot's comparable ids (phone digits and `<lid>@lid`). */
  ids: string[];
}

/** Whether a group message is addressed to the bot (mention or reply). */
export function isAddressedToBot(
  ctx: ContextInfoLike | null,
  bot: BotIdentity
): boolean {
  if (!ctx || !bot.ids.length) return false;
  const mine = new Set(bot.ids);
  if (idsOf(...(ctx.mentionedJid ?? [])).some(id => mine.has(id))) return true;
  return idsOf(ctx.participant).some(id => mine.has(id));
}

export function shouldRespondInGroup(input: {
  addressed: boolean;
  requireMention: boolean;
  fromMe: boolean;
}): boolean {
  if (input.fromMe) return false;
  return input.addressed || !input.requireMention;
}

/** Direct messages: only operators, matched on their phone digits. */
export function isDirectMessageAllowed(
  senderIds: string[],
  admins: ReadonlySet<string>
): boolean {
  return senderIds.some(id => admins.has(id));
}
