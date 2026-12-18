// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The deployment's one email transport is shared with Holons ID: it lives in
// @holons/auth-server (mail.ts), where the env it reads is documented. This
// file keeps the web's imports.

export {
  createConsoleEmailTransport,
  createWebhookEmailTransport,
  createSmtpEmailTransport,
  emailTransportFromEnv,
} from "@holons/auth-server";
