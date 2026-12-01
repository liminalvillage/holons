// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import {
  APPLE_TEAM_ID,
  appleAppSiteAssociation,
  assetLinks,
  parseCertFingerprints,
  wellKnownJson,
} from "./app-links.js";

const FP =
  "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5";

describe("apple-app-site-association", () => {
  it("names TEAM.bundle for universal links and web credentials", () => {
    const aasa = appleAppSiteAssociation({
      bundleId: "it.rigenerativa.holons",
      components: [{ "/": "/api/*", exclude: true }, { "/": "/*" }],
    }) as any;
    const id = `${APPLE_TEAM_ID}.it.rigenerativa.holons`;
    expect(id).toBe("J9HFMWY2G6.it.rigenerativa.holons");
    expect(aasa.applinks.details[0].appIDs).toEqual([id]);
    expect(aasa.applinks.details[0].components[0]).toEqual({
      "/": "/api/*",
      exclude: true,
    });
    expect(aasa.webcredentials.apps).toEqual([id]);
  });
  it("refuses a malformed bundle id", () => {
    expect(() =>
      appleAppSiteAssociation({ bundleId: "a b", components: [] }),
    ).toThrow();
  });
});

describe("assetlinks.json", () => {
  it("parses fingerprints with or without colons, dropping junk and repeats", () => {
    const bare = FP.replace(/:/g, "").toLowerCase();
    expect(parseCertFingerprints(`${FP}, ${bare} nonsense AB:CD`)).toEqual([FP]);
    expect(parseCertFingerprints(undefined)).toEqual([]);
  });
  it("lists the app with its fingerprints, for links and credentials", () => {
    const [st] = assetLinks({
      packageName: "it.rigenerativa.hubsnetwork",
      fingerprints: [FP],
    }) as any[];
    expect(st.relation).toContain("delegate_permission/common.handle_all_urls");
    expect(st.relation).toContain("delegate_permission/common.get_login_creds");
    expect(st.target).toEqual({
      namespace: "android_app",
      package_name: "it.rigenerativa.hubsnetwork",
      sha256_cert_fingerprints: [FP],
    });
  });
  it("verifies nothing until a fingerprint is configured", () => {
    expect(assetLinks({ packageName: "it.x", fingerprints: [] })).toEqual([]);
  });
});

describe("wellKnownJson", () => {
  it("serves application/json", async () => {
    const res = wellKnownJson({ a: 1 });
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({ a: 1 });
  });
});
