// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * When a Telegram group message is for the assistant (pure): the bot is
 * @mentioned (by username, or a text mention of its id) or the message
 * replies to one of the bot's own messages. Commands are never for the
 * assistant (their modules answer them), and neither is the bot itself.
 */

export interface TgEntity {
  type: string;
  offset: number;
  length: number;
  user?: { id: number };
}

export interface TgMessageLike {
  text?: string;
  caption?: string;
  entities?: TgEntity[];
  caption_entities?: TgEntity[];
  from?: { id: number; is_bot?: boolean };
  reply_to_message?: { from?: { id: number } };
  voice?: unknown;
  audio?: unknown;
  photo?: unknown[];
}

export interface TgBot {
  id: number;
  username?: string;
}

function textOf(m: TgMessageLike): { text: string; entities: TgEntity[] } {
  if (typeof m.text === 'string')
    return { text: m.text, entities: m.entities ?? [] };
  return { text: m.caption ?? '', entities: m.caption_entities ?? [] };
}

/** The mention entities that name this bot. */
function botMentions(m: TgMessageLike, bot: TgBot): TgEntity[] {
  const { text, entities } = textOf(m);
  const name = bot.username?.replace(/^@/, '').toLowerCase();
  return entities.filter(e => {
    if (e.type === 'text_mention') return e.user?.id === bot.id;
    if (e.type !== 'mention' || !name) return false;
    return text.slice(e.offset + 1, e.offset + e.length).toLowerCase() === name;
  });
}

/** Is the message a command (`/x`, `/x@Bot`)? Those belong to their modules. */
export function isCommandText(text: string | undefined): boolean {
  return /^\/[A-Za-z0-9_]+(@\w+)?(\s|$)/.test(String(text ?? '').trim());
}

/** Is this group message addressed to the assistant? */
export function isAddressedToBot(m: TgMessageLike, bot: TgBot): boolean {
  if (!m || m.from?.is_bot) return false;
  const { text } = textOf(m);
  if (isCommandText(text)) return false;
  if (m.reply_to_message?.from?.id === bot.id) return true;
  return botMentions(m, bot).length > 0;
}

/** The request without the bot's own mentions, whitespace tidied. */
export function textWithoutBotMention(m: TgMessageLike, bot: TgBot): string {
  const { text } = textOf(m);
  const cuts = botMentions(m, bot).sort((a, b) => b.offset - a.offset);
  let out = text;
  for (const e of cuts)
    out = out.slice(0, e.offset) + out.slice(e.offset + e.length);
  return out
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:;-]+/, '')
    .trim();
}
