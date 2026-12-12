// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Reading Baileys messages (pure). Only the fields the bot needs: the text,
 * who is mentioned, what is quoted, whether it is a voice note, and whether
 * it carries (or quotes) a photo.
 */

/** The slice of `proto.IContextInfo` read here. */
export interface ContextInfoLike {
  mentionedJid?: string[] | null;
  participant?: string | null;
  stanzaId?: string | null;
  /** The message being replied to (a photo someone sent earlier, say). */
  quotedMessage?: MessageLike | null;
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
    mimetype?: string | null;
    fileLength?: number | string | { toNumber(): number } | null;
    contextInfo?: ContextInfoLike | null;
  } | null;
  videoMessage?: {
    caption?: string | null;
    contextInfo?: ContextInfoLike | null;
  } | null;
  documentMessage?: {
    caption?: string | null;
    mimetype?: string | null;
    fileName?: string | null;
    fileLength?: number | string | { toNumber(): number } | null;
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
    m.documentMessage?.caption ??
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
    m.documentMessage?.contextInfo ??
    null
  );
}

export function isVoiceNote(message: MessageLike | null | undefined): boolean {
  return Boolean(unwrap(message)?.audioMessage);
}

/** Whether the message itself is a photo. */
export function hasImage(message: MessageLike | null | undefined): boolean {
  return Boolean(unwrap(message)?.imageMessage);
}

/** The declared size of a photo in bytes (0 when unknown). */
export function imageSize(message: MessageLike | null | undefined): number {
  const len = unwrap(message)?.imageMessage?.fileLength;
  if (len == null) return 0;
  if (typeof len === 'object') return Number(len.toNumber?.() ?? 0);
  return Number(len) || 0;
}

const isPdf = (m: MessageLike | null | undefined): boolean =>
  /^application\/pdf\b/i.test(m?.documentMessage?.mimetype ?? '');

/** Whether the message itself is a PDF document. */
export function hasDocument(message: MessageLike | null | undefined): boolean {
  return isPdf(unwrap(message));
}

/** A document's name as sent and its declared size in bytes (0 when unknown). */
export function documentInfo(message: MessageLike | null | undefined): {
  name?: string;
  size: number;
} {
  const d = unwrap(message)?.documentMessage;
  const len = d?.fileLength;
  const size =
    len == null
      ? 0
      : typeof len === 'object'
        ? Number(len.toNumber?.() ?? 0)
        : Number(len) || 0;
  const name = d?.fileName?.trim();
  return { ...(name ? { name } : {}), size };
}

/** The quoted message as a downloadable message (its key rebuilt from the context). */
function quotedAs<K extends { remoteJid?: string | null }>(
  key: K,
  message: MessageLike | null | undefined,
  has: (m: MessageLike) => boolean
): {
  key: {
    remoteJid?: string | null;
    id?: string | null;
    participant?: string | null;
    fromMe: boolean;
  };
  message: MessageLike;
} | null {
  const ctx = contextInfoOf(message);
  const quoted = unwrap(ctx?.quotedMessage);
  if (!ctx || !quoted || !has(quoted)) return null;
  return {
    key: {
      remoteJid: key.remoteJid,
      id: ctx.stanzaId,
      participant: ctx.participant,
      fromMe: false,
    },
    message: quoted,
  };
}

/**
 * The photo a message replies to, as a downloadable message: "@bot add
 * this picture to the task" sent as a reply to someone's photo. Null when
 * the quoted message is not a photo.
 */
export function quotedImage<K extends { remoteJid?: string | null }>(
  key: K,
  message: MessageLike | null | undefined
) {
  return quotedAs(key, message, m => Boolean(m.imageMessage));
}

/**
 * The PDF a message replies to, as a downloadable message: "@bot keep this"
 * sent as a reply to someone's document.
 */
export function quotedDocument<K extends { remoteJid?: string | null }>(
  key: K,
  message: MessageLike | null | undefined
) {
  return quotedAs(key, message, isPdf);
}

/**
 * The voice note a message replies to, as a downloadable message: "@bot make
 * a task from this" sent as a reply to someone's voice note.
 */
export function quotedAudio<K extends { remoteJid?: string | null }>(
  key: K,
  message: MessageLike | null | undefined
) {
  return quotedAs(key, message, m => Boolean(m.audioMessage));
}

/** The message being replied to: its id, author and text (or caption). */
export function quotedInfo(message: MessageLike | null | undefined): {
  id: string | null;
  participant: string | null;
  text: string;
} | null {
  const ctx = contextInfoOf(message);
  if (!ctx?.quotedMessage) return null;
  return {
    id: ctx.stanzaId ?? null,
    participant: ctx.participant ?? null,
    text: extractText(ctx.quotedMessage),
  };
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
