// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /.well-known/apple-app-site-association — lets the Hubs Network iOS app
// (J9HFMWY2G6.it.rigenerativa.hubsnetwork) open hubs.network links (universal links) and use
// this domain's passkeys and passwords (webcredentials). The app claims the
// domain in ios/App/App/App.entitlements; Apple's CDN fetches this file.
// First matching rule wins.

import type { RequestHandler } from "./$types";
import { appleAppSiteAssociation, wellKnownJson } from "@holons/auth-server";

export const prerender = false;

export const GET: RequestHandler = () =>
  wellKnownJson(
    appleAppSiteAssociation({
      bundleId: "it.rigenerativa.hubsnetwork",
      components: [
        {
          "/": "/api/*",
          exclude: true,
          comment: "server routes stay on the web",
        },
        { "/": "/.well-known/*", exclude: true },
        {
          "/": "/*",
          comment: "a holon board: /<holon>/<tab>, and the dock at /",
        },
      ],
    }),
  );
