// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The two files a site serves so its native app may open its links and use
// its credentials:
//
//   /.well-known/apple-app-site-association  (iOS universal links +
//       webcredentials: passkeys / passwords bound to the domain)
//   /.well-known/assetlinks.json             (Android App Links, verified)
//
// Both name the app (Apple team + bundle id; Android package + signing
// certificate fingerprints). The Android fingerprints are not known in the
// repo — the Play upload key and Play App Signing's key are made outside it
// — so they come from the deploy's env (ANDROID_CERT_SHA256, comma-separated
// "AB:CD:…" SHA-256s). Without one, assetlinks.json lists no target, which
// verifies nothing rather than something wrong.

/** The Apple Developer team that signs the apps (same as KronOS). */
export const APPLE_TEAM_ID = "J9HFMWY2G6";

/** One path rule of an AASA `components` list (iOS 13+). */
export interface AppLinkComponent {
  "/": string;
  "#"?: string;
  exclude?: boolean;
  comment?: string;
}

/** The AASA document for one app on one site. */
export function appleAppSiteAssociation(opts: {
  bundleId: string;
  components: AppLinkComponent[];
  teamId?: string;
}): Record<string, unknown> {
  if (!/^[A-Za-z0-9.-]+$/.test(opts.bundleId))
    throw new Error("app links: malformed bundle id");
  const appID = `${opts.teamId ?? APPLE_TEAM_ID}.${opts.bundleId}`;
  return {
    applinks: {
      details: [{ appIDs: [appID], components: opts.components }],
    },
    webcredentials: { apps: [appID] },
  };
}

const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/**
 * Parse ANDROID_CERT_SHA256: comma/space-separated SHA-256 fingerprints,
 * with or without colons, any case. Anything malformed is dropped.
 */
export function parseCertFingerprints(raw: string | null | undefined): string[] {
  const out: string[] = [];
  for (const part of String(raw ?? "").split(/[\s,]+/)) {
    const hex = part.replace(/:/g, "").toUpperCase();
    if (!/^[0-9A-F]{64}$/.test(hex)) continue;
    const fp = hex.match(/../g)!.join(":");
    if (FINGERPRINT.test(fp) && !out.includes(fp)) out.push(fp);
  }
  return out;
}

/** The Digital Asset Links statement list for one Android app. */
export function assetLinks(opts: {
  packageName: string;
  fingerprints: string[];
}): unknown[] {
  if (!/^[A-Za-z0-9_.]+$/.test(opts.packageName))
    throw new Error("app links: malformed package name");
  if (!opts.fingerprints.length) return [];
  return [
    {
      relation: [
        "delegate_permission/common.handle_all_urls",
        "delegate_permission/common.get_login_creds",
      ],
      target: {
        namespace: "android_app",
        package_name: opts.packageName,
        sha256_cert_fingerprints: opts.fingerprints,
      },
    },
  ];
}

/** A JSON response for either file: no redirect, application/json, cached an hour. */
export function wellKnownJson(body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=3600",
    },
  });
}
