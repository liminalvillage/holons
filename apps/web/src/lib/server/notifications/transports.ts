// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server-side notification transports. Core (@holons/core/notifications)
// decides WHO gets WHAT; these adapters only move bytes.
//
//   email     SMTP via nodemailer when SMTP_HOST is set, otherwise a console
//             adapter that logs the message (dev / unconfigured deployments).
//   telegram  Bot API sendMessage when BOT_TOKEN is set; omitted otherwise.
//
// Env: SMTP_HOST, SMTP_PORT (587), SMTP_SECURE (true for 465), SMTP_USER,
//      SMTP_PASS, SMTP_FROM ("Holons <noreply@example.org>"), BOT_TOKEN.

import nodemailer from "nodemailer";
import type { RenderedMessage, Transport } from "@holons/core/notifications";

type Env = Record<string, string | undefined>;

export function consoleEmailTransport(
  log: (line: string) => void = console.info,
): Transport {
  return {
    channel: "email",
    async send(address, message) {
      log(`[notify:console] email to ${address}: ${message.subject}`);
    },
  };
}

export function smtpEmailTransport(env: Env): Transport {
  const port = Number(env.SMTP_PORT || 587);
  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465,
    auth: env.SMTP_USER
      ? { user: env.SMTP_USER, pass: env.SMTP_PASS }
      : undefined,
  });
  const from = env.SMTP_FROM || env.SMTP_USER || "holons@localhost";
  return {
    channel: "email",
    async send(address, message: RenderedMessage) {
      await transporter.sendMail({
        from,
        to: address,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
    },
  };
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
  const out: Transport[] = [
    env.SMTP_HOST ? smtpEmailTransport(env) : consoleEmailTransport(),
  ];
  if (env.BOT_TOKEN) out.push(telegramTransport(env.BOT_TOKEN));
  return out;
}
