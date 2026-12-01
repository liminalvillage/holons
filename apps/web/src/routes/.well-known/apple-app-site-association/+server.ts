// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /.well-known/apple-app-site-association — lets the Holons iOS app
// (J9HFMWY2G6.it.rigenerativa.holons) open dashboard.holons.io links (universal links) and use
// this domain's passkeys and passwords (webcredentials). The app claims the
// domain in ios/App/App/App.entitlements; Apple's CDN fetches this file.
// First matching rule wins.

import type { RequestHandler } from "./$types";
import { appleAppSiteAssociation, wellKnownJson } from "@holons/auth-server";

export const prerender = false;

export const GET: RequestHandler = () =>
  wellKnownJson(
    appleAppSiteAssociation({
      bundleId: "it.rigenerativa.holons",
      components: [
        {
          "/": "/auth/app",
          comment: "an emailed sign-in link the app asked for (#magic=…)",
        },
        { "/": "/auth/app/*" },
        {
          "/": "/api/*",
          exclude: true,
          comment: "server routes stay on the web",
        },
        { "/": "/.well-known/*", exclude: true },
        {
          "/": "/",
          exclude: true,
          comment:
            "the web sign-in link (/#magic=…) is redeemed by the browser",
        },
        { "/": "/demo*", exclude: true },
        { "/": "/*-demo*", exclude: true },
        { "/": "/*", comment: "a holon page: /<holon>/<view>, /invite, …" },
      ],
    }),
  );
