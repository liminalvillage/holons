// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Email transports for magic links. Auth depends only on core's minimal
// `EmailTransport` ({ send(message) }), so a notifications-domain transport
// (SMTP, a provider API) drops in without touching auth.
//
//   EMAIL_TRANSPORT=console   log the message (dev only — refused in prod,
//                             because a logged link is a usable login)
//   EMAIL_TRANSPORT=webhook   POST {to, subject, text, html} as JSON to
//                             EMAIL_WEBHOOK_URL (Bearer EMAIL_WEBHOOK_TOKEN):
//                             any mail relay / automation endpoint
//   (unset)                   no email sign-in — the option is not shown

import type { EmailMessage, EmailTransport, EnvLike } from "@holons/core/auth";

export function createConsoleEmailTransport(
  log: (line: string) => void = (l) => console.info(l),
): EmailTransport {
  return {
    async send(m: EmailMessage) {
      log(`[email:console] to=${m.to} subject=${m.subject}\n${m.text}`);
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

/** The configured transport, or null (email sign-in unavailable). */
export function emailTransportFromEnv(
  env: EnvLike,
  opts: { production: boolean },
): { transport: EmailTransport | null; error?: string } {
  const kind = (env.EMAIL_TRANSPORT || "").trim().toLowerCase();
  if (!kind) return { transport: null };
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
