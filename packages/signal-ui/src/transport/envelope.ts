// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Reading what signal-cli-rest-api delivers on its receive websocket (pure).
 * Only what the bot needs: who sent it (their ACI — the account UUID — is
 * the identity; the phone number is used for operator matching only and
 * never leaves the process), which group, the text with mentions, the quote,
 * and the attachments.
 */

/** U+FFFC: where Signal puts a mention inside the message text. */
export const MENTION_PLACEHOLDER = '\uFFFC';

export interface RawMention {
  uuid?: string | null;
  number?: string | null;
  name?: string | null;
  start?: number | null;
  length?: number | null;
}

export interface RawAttachment {
  id?: string | null;
  contentType?: string | null;
  filename?: string | null;
  size?: number | null;
  isVoiceNote?: boolean | null;
}

export interface RawDataMessage {
  message?: string | null;
  timestamp?: number | null;
  groupInfo?: {
    groupId?: string | null;
    groupName?: string | null;
    type?: string | null;
  } | null;
  mentions?: RawMention[] | null;
  quote?: {
    id?: number | null;
    author?: string | null;
    authorNumber?: string | null;
    authorUuid?: string | null;
    text?: string | null;
  } | null;
  attachments?: RawAttachment[] | null;
  reaction?: unknown;
  remoteDelete?: unknown;
  sticker?: unknown;
}

/** One frame of `GET /v1/receive/{number}` (websocket, json-rpc mode). */
export interface RawReceive {
  account?: string | null;
  envelope?: {
    source?: string | null;
    sourceNumber?: string | null;
    sourceUuid?: string | null;
    sourceName?: string | null;
    timestamp?: number | null;
    dataMessage?: RawDataMessage | null;
    editMessage?: { dataMessage?: RawDataMessage | null } | null;
    syncMessage?: unknown;
  } | null;
}

export interface Mention {
  uuid: string | null;
  number: string | null;
  start: number;
  length: number;
}

export interface Attachment {
  id: string;
  contentType: string;
  size: number;
  isVoiceNote: boolean;
  /** The file's name as sent, when Signal gave one. */
  filename?: string;
}

/** A message the bot may act on, normalised. */
export interface SignalMessage {
  /** Sender ACI, lowercase UUID. */
  sourceUuid: string;
  /** Sender phone number when Signal shares it (operator matching only). */
  sourceNumber: string | null;
  sourceName: string | null;
  /** Message timestamp — Signal's message id (quotes refer to it). */
  timestamp: number;
  /** Raw group id (groupInfo.groupId), null for a direct message. */
  groupId: string | null;
  groupName: string | null;
  /** Group state changed (members, title, admins): refresh it. */
  groupUpdate: boolean;
  text: string;
  mentions: Mention[];
  quote: {
    authorUuid: string | null;
    authorNumber: string | null;
    /** Timestamp of the quoted message (Signal's message id). */
    timestamp: number | null;
  } | null;
  attachments: Attachment[];
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A normalised ACI (lowercase UUID) or null. */
export function aciOf(value: unknown): string | null {
  const s = typeof value === 'string' ? value.trim() : '';
  return UUID_RE.test(s) ? s.toLowerCase() : null;
}

/** Digits of a phone number, for comparing (`+39 333…` → `39333…`). */
export function phoneDigits(value: unknown): string | null {
  const d = String(value ?? '').replace(/\D/g, '');
  return d.length >= 6 ? d : null;
}

/**
 * Operator list: E.164 numbers and/or ACIs, comma-separated. Both forms
 * normalised (digits / lowercase UUID).
 */
export function parseAdminList(raw: string | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  for (const part of String(raw ?? '').split(',')) {
    const id = aciOf(part) ?? phoneDigits(part);
    if (id) out.add(id);
  }
  return out;
}

/** Parse one receive frame; null for anything that is not a usable message. */
export function parseReceive(frame: unknown): SignalMessage | null {
  const env = (frame as RawReceive | null)?.envelope;
  if (!env) return null;
  const data = env.dataMessage ?? env.editMessage?.dataMessage ?? null;
  if (!data) return null; // receipts, typing, sync copies of our own sends
  if (data.reaction || data.remoteDelete) return null;
  const sourceUuid = aciOf(env.sourceUuid) ?? aciOf(env.source);
  if (!sourceUuid) return null;
  const group = data.groupInfo ?? null;
  return {
    sourceUuid,
    sourceNumber:
      env.sourceNumber ?? (aciOf(env.source) ? null : (env.source ?? null)),
    sourceName: env.sourceName?.trim() || null,
    timestamp: Number(data.timestamp ?? env.timestamp ?? 0),
    groupId: group?.groupId ?? null,
    groupName: group?.groupName ?? null,
    groupUpdate: group?.type === 'UPDATE',
    text: data.message ?? '',
    mentions: (data.mentions ?? []).map(m => ({
      uuid: aciOf(m.uuid),
      number: m.number ?? null,
      start: Number(m.start ?? 0),
      length: Number(m.length ?? 1),
    })),
    quote: data.quote
      ? {
          authorUuid: aciOf(data.quote.authorUuid) ?? aciOf(data.quote.author),
          authorNumber: data.quote.authorNumber ?? null,
          timestamp:
            Number.isFinite(Number(data.quote.id)) && Number(data.quote.id) > 0
              ? Number(data.quote.id)
              : null,
        }
      : null,
    attachments: (data.attachments ?? [])
      .filter(a => a?.id)
      .map(a => ({
        id: String(a.id),
        contentType: String(a.contentType ?? 'application/octet-stream'),
        size: Number(a.size ?? 0),
        isVoiceNote: Boolean(a.isVoiceNote),
        ...(a.filename?.trim() ? { filename: a.filename.trim() } : {}),
      })),
  };
}

/** The bot as Signal identifies it. */
export interface BotIdentity {
  /** The bot's ACI, once known. */
  uuid: string | null;
  /** The bot's number (SIGNAL_NUMBER), digits. */
  number: string | null;
}

function isBot(
  uuid: string | null,
  number: string | null | undefined,
  bot: BotIdentity
): boolean {
  if (uuid && bot.uuid && uuid === bot.uuid) return true;
  const d = phoneDigits(number);
  return Boolean(d && bot.number && d === bot.number);
}

/** Whether a group message is addressed to the bot (mention or reply). */
export function isAddressedToBot(
  msg: SignalMessage,
  bot: BotIdentity
): boolean {
  if (msg.mentions.some(m => isBot(m.uuid, m.number, bot))) return true;
  return Boolean(
    msg.quote && isBot(msg.quote.authorUuid, msg.quote.authorNumber, bot)
  );
}

/**
 * The text with the bot's own mentions removed (the agent sees just the
 * request); other mentions become `@name` when known.
 */
export function textWithoutBotMentions(
  msg: SignalMessage,
  bot: BotIdentity,
  nameOf: (uuid: string) => string | undefined = () => undefined
): string {
  // Mentions index UTF-16 code units, like JS string offsets.
  let out = msg.text;
  const sorted = [...msg.mentions].sort((a, b) => b.start - a.start);
  for (const m of sorted) {
    if (m.start < 0 || m.start + m.length > out.length) continue;
    const name = m.uuid ? nameOf(m.uuid) : undefined;
    const repl = isBot(m.uuid, m.number, bot) ? ' ' : name ? `@${name}` : '';
    out = out.slice(0, m.start) + repl + out.slice(m.start + m.length);
  }
  return out.split(MENTION_PLACEHOLDER).join('').replace(/\s+/g, ' ').trim();
}

export function isImage(a: Attachment): boolean {
  return /^image\/(jpeg|png|webp|gif)$/i.test(a.contentType);
}

export function isPdf(a: Attachment): boolean {
  return /^application\/pdf\b/i.test(a.contentType);
}

export function isAudio(a: Attachment): boolean {
  return a.isVoiceNote || /^audio\//i.test(a.contentType);
}
