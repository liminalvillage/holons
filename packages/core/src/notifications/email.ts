// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The one email seam. Every part of core that sends mail — auth magic links,
// org invites, notification deliveries — talks to this `EmailTransport`; a
// server builds exactly one (SMTP, webhook, console) and hands it to all of
// them. `emailChannel` adapts it to the notifications `Transport` shape so the
// dispatcher and the sign-in flow share the same adapter.

import type { RenderedMessage, Transport } from './types.js';

/** One outgoing email. Structural on purpose: any provider adapter fits. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** The only thing core needs from an email system. */
export interface EmailTransport {
  send(message: EmailMessage): Promise<void>;
}

/** The notifications `email` channel, backed by an `EmailTransport`. */
export function emailChannel(transport: EmailTransport): Transport {
  return {
    channel: 'email',
    async send(address: string, message: RenderedMessage) {
      await transport.send({ to: address, subject: message.subject, text: message.text, html: message.html });
    },
  };
}
