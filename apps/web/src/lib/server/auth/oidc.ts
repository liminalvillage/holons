// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The network half of OpenID Connect sign-in is shared with Holons ID: it
// lives in @holons/auth-server (oidc.ts). This file keeps the web's imports.

export {
  buildOidcAuthorizationUrl,
  discover,
  exchangeOidcCode,
  generatePkce,
  generateState,
  type OidcDiscovery,
} from "@holons/auth-server";
