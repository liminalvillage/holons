// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The settings every chat bot shares, read from the environment. Each one
 * has a CHAT_* name for both bots and, where a bot had its own name before,
 * a per-surface override (WHATSAPP_AUTO_CREATE, SIGNAL_AUTO_CREATE) that
 * wins when set. Defaults are the safe ones: no automatic founding, history
 * in memory only, member re-check before writes within a minute.
 */
import {
  DEFAULT_AUTO_FOUND_PER_DAY,
  LINK_CODE_TTL_MS,
  type AutoFoundPolicy,
} from '@holons/core/sandbox';
import { premiumMode, type PremiumMode } from '@holons/core/premium';
import { HISTORY_TTL_MS, MAX_HISTORY_MESSAGES } from '../history.js';

function flag(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  return !/^(0|false|no|off)$/i.test(raw.trim());
}

function num(raw: string | undefined, fallback: number, min = 0): number {
  const n = Number(String(raw ?? '').trim());
  return raw !== undefined &&
    raw.trim() !== '' &&
    Number.isFinite(n) &&
    n >= min
    ? n
    : fallback;
}

/**
 * Transport ids in an allowlist: E.164 numbers become digits, ACIs and
 * LIDs are lowercased.
 */
export function parseIdList(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of String(raw ?? '').split(/[,;\n]+/)) {
    const v = part.trim();
    if (!v) continue;
    if (/^[+\d][\d\s().-]*$/.test(v)) {
      const digits = v.replace(/\D/g, '').replace(/^00/, '');
      if (digits.length >= 6) out.add(digits);
    } else out.add(v.toLowerCase());
  }
  return out;
}

export interface ChatConfig {
  /** CHAT_AUTO_CREATE_HOLONS (+ CHAT_AUTO_CREATE_ALLOWLIST, CHAT_AUTO_CREATE_PER_DAY). */
  readonly autoFound: AutoFoundPolicy;
  /** CHAT_LINK_CODE_TTL_MINUTES. */
  readonly linkCodeTtlMs: number;
  /** CHAT_HISTORY_DIR: persist per-group history here (unset = memory only). */
  readonly historyDir: string | null;
  /** CHAT_HISTORY_TTL_HOURS. */
  readonly historyTtlMs: number;
  /** CHAT_HISTORY_MAX_MESSAGES. */
  readonly historyMaxMessages: number;
  /** CHAT_MEMBER_RECHECK_SECONDS: roster age allowed before a write. */
  readonly memberRecheckMs: number;
  /** CHAT_AUTO_ATTACH_PICTURES. */
  readonly autoAttachPictures: boolean;
  /** CHAT_BOARDS: rendered task/calendar/roles images. */
  readonly boards: boolean;
  /**
   * CHAT_REACTIONS: the assistant marks a message (👀 while it works and
   * when it took something in, ✅ when it did what was asked) instead of
   * answering "noted" or "done" in words. Default on.
   */
  readonly reactions: boolean;
  /** CHAT_FFMPEG: binary for voice-note conversion ('off' = never). */
  readonly ffmpeg: string | null;
  /** CHAT_ATTACHMENT_CACHE_MINUTES: how long received photos can be replied to. */
  readonly attachmentCacheMs: number;
  /** CHAT_PROACTIVE_SECONDS: poll interval for unprompted posts (0 = off). */
  readonly proactiveMs: number;
  /** CHAT_REMINDER_GRACE_HOURS: a reminder later than this is recorded missed, not sent. */
  readonly reminderGraceMs: number;
  /**
   * CHAT_TELEGRAM_BOT: the Telegram bot's username (no @), named when a
   * personal link code (`/linkcode me`) says where to send it. Unset = "the
   * Holons Telegram bot".
   */
  readonly telegramBot: string | null;
  /**
   * CHAT_PUBLISH_PROFILES: publish the chat name and profile photo of members
   * who have signed in (their `users` record and their own kind 0). Default
   * on; nobody else's is ever published.
   */
  readonly publishProfiles: boolean;
  /**
   * AI_PREMIUM: 'required' = plain-language turns need the holon to have AI
   * premium (`@holons/core/premium`); off (default) = every bound group.
   */
  readonly premium: PremiumMode;
  /** PREMIUM_PRICE_TEXT: the price as people read it ("250 Stars or €5 a month"). */
  readonly premiumPrice: string | null;
  /** PREMIUM_WEB_URL: the web app whose `/<holon>/premium` page takes cards (default: the dashboard). */
  readonly premiumWebUrl: string | null;
}

export function loadChatConfig(
  env: NodeJS.ProcessEnv = process.env,
  /** Per-surface prefix for legacy overrides, e.g. 'SIGNAL'. */
  surface?: string
): ChatConfig {
  const legacyAuto = surface ? env[`${surface}_AUTO_CREATE`] : undefined;
  const autoRaw = legacyAuto?.trim() ? legacyAuto : env.CHAT_AUTO_CREATE_HOLONS;
  const ffmpeg = (env.CHAT_FFMPEG ?? 'ffmpeg').trim();
  return {
    autoFound: {
      enabled: flag(autoRaw, false),
      allowlist: parseIdList(env.CHAT_AUTO_CREATE_ALLOWLIST),
      perDay: num(env.CHAT_AUTO_CREATE_PER_DAY, DEFAULT_AUTO_FOUND_PER_DAY),
    },
    linkCodeTtlMs:
      num(env.CHAT_LINK_CODE_TTL_MINUTES, LINK_CODE_TTL_MS / 60000, 1) * 60000,
    historyDir: env.CHAT_HISTORY_DIR?.trim() || null,
    historyTtlMs:
      num(env.CHAT_HISTORY_TTL_HOURS, HISTORY_TTL_MS / 3600000, 0.01) * 3600000,
    historyMaxMessages: Math.floor(
      num(env.CHAT_HISTORY_MAX_MESSAGES, MAX_HISTORY_MESSAGES, 2)
    ),
    memberRecheckMs: num(env.CHAT_MEMBER_RECHECK_SECONDS, 60, 0) * 1000,
    autoAttachPictures: flag(env.CHAT_AUTO_ATTACH_PICTURES, true),
    boards: flag(env.CHAT_BOARDS, true),
    reactions: flag(env.CHAT_REACTIONS, true),
    ffmpeg: !ffmpeg || /^(off|false|no|0|none)$/i.test(ffmpeg) ? null : ffmpeg,
    attachmentCacheMs: num(env.CHAT_ATTACHMENT_CACHE_MINUTES, 30, 0) * 60000,
    proactiveMs: num(env.CHAT_PROACTIVE_SECONDS, 60, 0) * 1000,
    reminderGraceMs: num(env.CHAT_REMINDER_GRACE_HOURS, 24, 0) * 3600000,
    telegramBot: env.CHAT_TELEGRAM_BOT?.trim().replace(/^@/, '') || null,
    publishProfiles: flag(env.CHAT_PUBLISH_PROFILES, true),
    premium: premiumMode(env.AI_PREMIUM),
    premiumPrice: env.PREMIUM_PRICE_TEXT?.trim() || null,
    premiumWebUrl: env.PREMIUM_WEB_URL?.trim() || null,
  };
}
