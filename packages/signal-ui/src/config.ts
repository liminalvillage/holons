// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Environment configuration for the Signal UI.
 *
 * Loads the monorepo-root `.env` first (shared with the other UIs), then a
 * package-local `.env`. In Docker the variables come from `env_file`.
 */
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  envFlag,
  loadChatConfig,
  type ChatConfig,
} from '@holons/chat-ui/runtime';
import { parseInviteMode, type InviteMode } from '@holons/core/sandbox';
import { aciOf, parseAdminList } from './transport/envelope.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// packages/signal-ui/src -> repo root is three levels up.
dotenv.config({ path: resolve(__dirname, '../../../.env'), quiet: true });
dotenv.config({ quiet: true });

export interface SignalConfig {
  /** The bot's registered/linked Signal number, E.164 (REST API account). */
  readonly number: string | null;
  /** The bot's ACI, if known up front (else learned from the group list). */
  readonly botAci: string | null;
  /** signal-cli-rest-api base URL. */
  readonly apiUrl: string;
  /** Operators allowed to DM the bot: E.164 numbers and/or ACIs. */
  readonly admins: ReadonlySet<string>;
  readonly requireMention: boolean;
  /** Found holons automatically (default false; CHAT_AUTO_CREATE_HOLONS / SIGNAL_AUTO_CREATE). */
  readonly autoCreate: boolean;
  /** Which group invitations to accept (SIGNAL_AUTO_JOIN, default 'admins'). */
  readonly autoJoin: InviteMode;
  /** Settings shared by the chat bots (CHAT_*). */
  readonly chat: ChatConfig;
  /** Re-read group rosters this often (Signal pushes no member events). */
  readonly groupRefreshMs: number;
  readonly appName: string;
  readonly derivationSecret: string | null;
  readonly model: string | undefined;
  readonly timeZone: string;
  readonly stt: 'openai' | 'off';
  readonly mediaServers: string | undefined;
  readonly pictures: boolean;
  readonly dashboardUrl: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SignalConfig {
  const number = env.SIGNAL_NUMBER?.trim() || null;
  const minutes = Number(env.SIGNAL_GROUP_REFRESH_MINUTES ?? '');
  const chat = loadChatConfig(env, 'SIGNAL');
  return {
    chat,
    number,
    botAci: aciOf(env.SIGNAL_ACI),
    apiUrl: env.SIGNAL_API_URL?.trim() || 'http://localhost:8080',
    admins: parseAdminList(env.SIGNAL_ADMINS),
    requireMention: envFlag(env.SIGNAL_REQUIRE_MENTION, true),
    autoCreate: chat.autoFound.enabled,
    autoJoin: parseInviteMode(env.SIGNAL_AUTO_JOIN, 'admins'),
    groupRefreshMs:
      (Number.isFinite(minutes) && minutes > 0 ? minutes : 10) * 60 * 1000,
    appName: env.HOLONS_APP || env.APPNAME || 'Holons',
    derivationSecret: env.NOSTR_DERIVATION_SECRET?.trim() || null,
    model: env.HOLONS_AI_MODEL?.trim() || undefined,
    timeZone: env.SIGNAL_TIMEZONE?.trim() || env.TZ?.trim() || 'Europe/Rome',
    stt:
      (env.SIGNAL_STT ?? (env.OPENAI_API_KEY ? 'openai' : 'off')).trim() ===
      'openai'
        ? 'openai'
        : 'off',
    mediaServers: env.MEDIA_SERVERS?.trim() || undefined,
    pictures: envFlag(env.SIGNAL_PICTURES, true),
    dashboardUrl:
      env.DASHBOARD_ADDRESS?.trim() || 'https://dashboard.holons.io',
  };
}
