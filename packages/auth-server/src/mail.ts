// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A deployment's ONE email transport (core's EmailTransport from
// @holons/core/notifications). Sign-in links and codes, org invites and
// notification deliveries all send through what this builds. It lives here
// because every server that signs people in by email needs it (the web
// dashboard, Holons ID).
//
//   EMAIL_TRANSPORT=smtp      nodemailer over SMTP_HOST/PORT/SECURE/USER/PASS,
//                             From: SMTP_FROM. Implied when SMTP_HOST is set
//                             and EMAIL_TRANSPORT is not.
//   EMAIL_TRANSPORT=webhook   POST {to, subject, text, html} as JSON to
//                             EMAIL_WEBHOOK_URL (Bearer EMAIL_WEBHOOK_TOKEN).
//                             Implied when EMAIL_WEBHOOK_URL is set (and
//                             SMTP_HOST and EMAIL_TRANSPORT are not).
//   EMAIL_TRANSPORT=console   log the message (dev only — refused in prod,
//                             because a logged link or code is a usable login)
//   (none of the above)       no transport: email sign-in is not offered

import nodemailer from "nodemailer";
import type { EmailMessage, EmailTransport } from "@holons/core/notifications";

type Env = Record<string, string | undefined>;

export function createConsoleEmailTransport(
  log: (line: string) => void = (l) => console.info(l),
): EmailTransport {
  return {
    async send(m: EmailMessage) {
      log(`[email:console] to=${m.to} subject=${m.subject}\n${m.text}`);
    },
  };
}

export function createSmtpEmailTransport(env: Env): EmailTransport {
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
    async send(m: EmailMessage) {
      await transporter.sendMail({
        from,
        to: m.to,
        subject: m.subject,
        text: m.text,
        html: m.html,
      });
    },
  };
}

export function createWebhookEmailTransport(opts: {
  url: string;
  token?: string;
  fetchFn?: typeof fetch;
}): EmailTransport {
  const fetchFn = opts.fetchFn ?? fetch;
  return {
    async send(m: EmailMessage) {
      const res = await fetchFn(opts.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        },
        body: JSON.stringify(m),
      });
      if (!res.ok) throw new Error(`email webhook failed (${res.status})`);
    },
  };
}

/** The configured transport, or null (no email delivery configured). */
export function emailTransportFromEnv(
  env: Env,
  opts: { production: boolean },
): { transport: EmailTransport | null; error?: string } {
  let kind = (env.EMAIL_TRANSPORT || "").trim().toLowerCase();
  if (!kind && (env.SMTP_HOST || "").trim()) kind = "smtp";
  if (!kind && (env.EMAIL_WEBHOOK_URL || "").trim()) kind = "webhook";
  if (!kind) return { transport: null };
  if (kind === "smtp") {
    if (!(env.SMTP_HOST || "").trim())
      return {
        transport: null,
        error: "EMAIL_TRANSPORT=smtp needs SMTP_HOST",
      };
    return { transport: createSmtpEmailTransport(env) };
  }
  if (kind === "console") {
    if (opts.production)
      return {
        transport: null,
        error: "EMAIL_TRANSPORT=console is refused in production builds",
      };
    return { transport: createConsoleEmailTransport() };
  }
  if (kind === "webhook") {
    const url = (env.EMAIL_WEBHOOK_URL || "").trim();
    if (
      !/^https:\/\//.test(url) &&
      !(url.startsWith("http://localhost") && !opts.production)
    )
      return {
        transport: null,
        error: "EMAIL_TRANSPORT=webhook needs an https EMAIL_WEBHOOK_URL",
      };
    return {
      transport: createWebhookEmailTransport({
        url,
        token: (env.EMAIL_WEBHOOK_TOKEN || "").trim() || undefined,
      }),
    };
  }
  return { transport: null, error: `EMAIL_TRANSPORT: unknown "${kind}"` };
}
