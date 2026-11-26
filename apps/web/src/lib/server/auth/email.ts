// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Magic links send through the deployment's one email transport, built by
// the notifications server module (SMTP, webhook or dev console). Auth only
// needs core's minimal `EmailTransport`; with none configured, email sign-in
// is not shown.

export {
  createConsoleEmailTransport,
  createWebhookEmailTransport,
  createSmtpEmailTransport,
  emailTransportFromEnv,
} from "../notifications/email";
