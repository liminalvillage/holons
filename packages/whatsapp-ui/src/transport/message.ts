// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Reading Baileys messages (pure). Only the fields the bot needs: the text,
 * who is mentioned, what is quoted, and whether it is a voice note.
 */

/** The slice of `proto.IContextInfo` read here. */
export interface ContextInfoLike {
  mentionedJid?: string[] | null;
  participant?: string | null;
  stanzaId?: string | null;
}

/** The slice of `proto.IMessage` read here (wrappers included). */
export interface MessageLike {
  conversation?: string | null;
  extendedTextMessage?: {
    text?: string | null;
    contextInfo?: ContextInfoLike | null;
  } | null;
  imageMessage?: {
    caption?: string | null;
    contextInfo?: ContextInfoLike | null;
  } | null;
  videoMessage?: {
    caption?: string | null;
    contextInfo?: ContextInfoLike | null;
  } | null;
  audioMessage?: {
    ptt?: boolean | null;
    mimetype?: string | null;
    seconds?: number | null;
    contextInfo?: ContextInfoLike | null;
  } | null;
  ephemeralMessage?: { message?: MessageLike | null } | null;
  viewOnceMessage?: { message?: MessageLike | null } | null;
  viewOnceMessageV2?: { message?: MessageLike | null } | null;
  documentWithCaptionMessage?: { message?: MessageLike | null } | null;
  editedMessage?: { message?: MessageLike | null } | null;
}

/** Peel the wrappers WhatsApp puts around real content. */
export function unwrap(
  message: MessageLike | null | undefined
): MessageLike | null {
  let m = message ?? null;
  for (let i = 0; m && i < 5; i++) {
    const inner =
      m.ephemeralMessage?.message ??
      m.viewOnceMessage?.message ??
      m.viewOnceMessageV2?.message ??
      m.documentWithCaptionMessage?.message ??
      m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

export function extractText(message: MessageLike | null | undefined): string {
  const m = unwrap(message);
  if (!m) return '';
  return (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    m.videoMessage?.caption ??
    ''
  ).trim();
}

export function contextInfoOf(
  message: MessageLike | null | undefined
): ContextInfoLike | null {
  const m = unwrap(message);
  if (!m) return null;
  return (
    m.extendedTextMessage?.contextInfo ??
    m.imageMessage?.contextInfo ??
    m.videoMessage?.contextInfo ??
    m.audioMessage?.contextInfo ??
    null
  );
}

export function isVoiceNote(message: MessageLike | null | undefined): boolean {
  return Boolean(unwrap(message)?.audioMessage);
}

/**
 * Remove the bot's own @-mention tokens (`@393515758241`, `@123456@lid` shows
 * as `@123456`) from the text so the agent sees just the request.
 */
export function stripBotMentions(text: string, botUsers: string[]): string {
  let out = text;
  for (const user of botUsers) {
    if (!user) continue;
    out = out.split(`@${user}`).join(' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}
