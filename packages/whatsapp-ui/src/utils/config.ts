// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Environment configuration for the WhatsApp UI.
 *
 * Loads the monorepo-root `.env` first (single source of truth shared with the
 * other UIs), then a package-local `.env` for overrides. In Docker the
 * variables come from `env_file` and neither file exists — that is fine.
 */
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadChatConfig, type ChatConfig } from '@holons/chat-ui/runtime';
import { parsePhoneList, phoneDigits } from '../transport/jid.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// packages/whatsapp-ui/src/utils -> repo root is four levels up.
dotenv.config({ path: resolve(__dirname, '../../../../.env'), quiet: true });
dotenv.config({ quiet: true });

export interface WhatsAppConfig {
  /** The bot's own number, digits only (for the pairing code). */
  readonly phone: string | null;
  /** Operators allowed to DM the bot, digits only. */
  readonly admins: ReadonlySet<string>;
  /** Where Baileys keeps its multi-file auth state. */
  readonly authDir: string;
  /** Optional PNG path the linking QR is written to. */
  readonly qrFile: string | null;
  /** Link by pairing code (default when a phone is set) or QR only. */
  readonly usePairingCode: boolean;
  /**
   * Found a holon for a group on first contact (else groups must be linked).
   * Default false: CHAT_AUTO_CREATE_HOLONS, or WHATSAPP_AUTO_CREATE to override.
   */
  readonly autoCreate: boolean;
  /** Settings shared by the chat bots (CHAT_*). */
  readonly chat: ChatConfig;
  /** Reply in groups only when @mentioned or replied to. */
  readonly requireMention: boolean;
  /** Holosphere application namespace. */
  readonly appName: string;
  /** Server secret member keys derive from (same as the Telegram bot's). */
  readonly derivationSecret: string | null;
  /** Claude model override for the agent. */
  readonly model: string | undefined;
  /** IANA timezone relative dates resolve against. */
  readonly timeZone: string;
  /** Voice-note transcription: 'openai' (needs OPENAI_API_KEY) or 'off'. */
  readonly stt: 'openai' | 'off';
  /** Blossom servers photos are hosted on and reply pictures fetched from. */
  readonly mediaServers: string | undefined;
  /** Host received photos so the agent can use them (WHATSAPP_PICTURES). */
  readonly pictures: boolean;
  /** Web dashboard base, for holon links and QR codes. */
  readonly dashboardUrl: string;
}

function flag(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  return !/^(0|false|no|off)$/i.test(raw.trim());
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env
): WhatsAppConfig {
  const phone = phoneDigits(env.WHATSAPP_PHONE ?? '');
  const chat = loadChatConfig(env, 'WHATSAPP');
  return {
    chat,
    phone,
    admins: parsePhoneList(env.WHATSAPP_ADMINS),
    authDir: env.WHATSAPP_AUTH_DIR?.trim() || './whatsapp-auth',
    qrFile: env.WHATSAPP_QR_FILE?.trim() || null,
    usePairingCode: flag(env.WHATSAPP_PAIRING_CODE, Boolean(phone)),
    autoCreate: chat.autoFound.enabled,
    requireMention: flag(env.WHATSAPP_REQUIRE_MENTION, true),
    appName: env.HOLONS_APP || env.APPNAME || 'Holons',
    derivationSecret: env.NOSTR_DERIVATION_SECRET?.trim() || null,
    model: env.HOLONS_AI_MODEL?.trim() || undefined,
    timeZone: env.WHATSAPP_TIMEZONE?.trim() || env.TZ?.trim() || 'Europe/Rome',
    stt:
      (env.WHATSAPP_STT ?? (env.OPENAI_API_KEY ? 'openai' : 'off')).trim() ===
      'openai'
        ? 'openai'
        : 'off',
    mediaServers: env.MEDIA_SERVERS?.trim() || undefined,
    pictures: flag(env.WHATSAPP_PICTURES, true),
    dashboardUrl:
      env.DASHBOARD_ADDRESS?.trim() || 'https://dashboard.holons.io',
  };
}
