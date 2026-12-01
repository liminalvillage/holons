// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /.well-known/assetlinks.json — Android App Links for the Hubs Network
// app (it.rigenerativa.hubsnetwork): verifies the https intent filters in
// android/app/src/main/AndroidManifest.xml, and shares this domain's
// credentials with the app.
//
// TODO(release): set ANDROID_CERT_SHA256 on the deploy to the SHA-256 of the
// Play upload key AND Play App Signing's app signing key (Play Console →
// Setup → App signing), comma-separated. Until then the list is empty and
// Android opens these links in the browser.

import type { RequestHandler } from "./$types";
import { env } from "$env/dynamic/private";
import {
  assetLinks,
  parseCertFingerprints,
  wellKnownJson,
} from "@holons/auth-server";

export const prerender = false;

export const GET: RequestHandler = () =>
  wellKnownJson(
    assetLinks({
      packageName: "it.rigenerativa.hubsnetwork",
      fingerprints: parseCertFingerprints(env.ANDROID_CERT_SHA256),
    }),
  );
