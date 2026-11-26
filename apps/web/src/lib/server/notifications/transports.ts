// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server-side notification transports. Core (@holons/core/notifications)
// decides WHO gets WHAT; these adapters only move bytes.
//
//   email     the deployment's one EmailTransport (./email.ts: SMTP, webhook,
//             dev console), else a subject-only console log.
//   telegram  Bot API sendMessage when BOT_TOKEN is set; omitted otherwise.
//
// Env: see ./email.ts for email; BOT_TOKEN for telegram.

import {
  emailChannel,
  type Transport,
} from "@holons/core/notifications";
import { emailTransportFromEnv } from "./email";

type Env = Record<string, string | undefined>;

/** Dev / unconfigured fallback: log who would have been mailed what. */
export function consoleEmailTransport(
  log: (line: string) => void = console.info,
): Transport {
  return emailChannel({
    async send(m) {
      log(`[notify:console] email to ${m.to}: ${m.subject}`);
    },
  });
}

export function telegramTransport(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Transport {
  return {
    channel: "telegram",
    async send(chatId, message) {
      const res = await fetchImpl(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: `${message.subject}\n\n${message.text}`.slice(0, 4000),
            disable_web_page_preview: true,
          }),
        },
      );
      if (!res.ok) throw new Error(`telegram sendMessage ${res.status}`);
    },
  };
}

/** Build the transports this deployment is configured for. */
export function createTransports(env: Env): Transport[] {
  // The same transport auth and invites use; notifications fall back to a
  // subject-only console log so nothing is dropped silently in dev.
  const mail = emailTransportFromEnv(env, {
    production: env.NODE_ENV === "production",
  }).transport;
  const out: Transport[] = [
    mail ? emailChannel(mail) : consoleEmailTransport(),
  ];
  if (env.BOT_TOKEN) out.push(telegramTransport(env.BOT_TOKEN));
  return out;
}
