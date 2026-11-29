// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from "vitest";
import {
  createSecretCustody,
  custodyFromEnv,
  deriveTelegramNostrKey,
} from "@holons/core/auth";
import { buildSessionResponse, custodialSubjectOf } from "./session-response.js";

const SECRET = "derivation-secret-for-tests";
const custody = createSecretCustody({ secret: SECRET });
const open = { allowKeyExport: true, custodialOnly: false };

describe("buildSessionResponse", () => {
  it("hands a Telegram session the SAME key the old derivation gave it", async () => {
    const res = await buildSessionResponse(
      { kind: "telegram", profile: { id: "235114395", username: "ann" } },
      { custody, policy: open },
    );
    const legacy = deriveTelegramNostrKey("235114395", SECRET);
    expect(res.nostrPrivateKey).toBe(legacy.privateKey);
    expect(res.nostrPublicKey).toBe(legacy.publicKey);
    expect(res.user?.id).toBe("235114395");
    expect(res.identity).toMatchObject({
      provider: "telegram",
      subject: "235114395",
      label: "@ann",
    });
  });

  it("derives separate keys for email and OIDC subjects (own namespaces)", async () => {
    const email = await buildSessionResponse(
      {
        kind: "custodial",
        provider: "email",
        subject: "235114395",
        profile: { email: "x@y.z" },
      },
      { custody, policy: open },
    );
    const oidc = await buildSessionResponse(
      {
        kind: "custodial",
        provider: "oidc",
        subject: "235114395",
        providerId: "google",
        profile: {},
      },
      { custody, policy: open },
    );
    const tg = deriveTelegramNostrKey("235114395", SECRET).publicKey;
    expect(email.user).toBeNull();
    expect(email.identity.provider).toBe("email");
    expect(email.identity.label).toBe("x@y.z");
    expect(new Set([email.nostrPublicKey, oidc.nostrPublicKey, tg]).size).toBe(
      3,
    );
  });

  it("gives key sessions no key and carries the edition policy", async () => {
    const res = await buildSessionResponse(
      { kind: "key", pubkey: "ab".repeat(32), provider: "nostr" },
      { custody: null, policy: { allowKeyExport: false, custodialOnly: true } },
    );
    expect(res.nostrPrivateKey).toBeUndefined();
    expect(res.identity).toEqual({
      provider: "nostr",
      pubkey: "ab".repeat(32),
    });
    expect(res.policy).toEqual({ allowKeyExport: false, custodialOnly: true });
  });

  it("fails loudly for custodial sessions when custody is missing", async () => {
    await expect(
      buildSessionResponse(
        { kind: "telegram", profile: { id: "1" } },
        { custody: null, policy: open },
      ),
    ).rejects.toThrow(/custody/);
  });

  it("lists the previous generation's pubkey during a rotation", async () => {
    const rotating = custodyFromEnv({
      NOSTR_DERIVATION_SECRET: "new-secret-xxxxxxxxxxxx",
      NOSTR_DERIVATION_SECRET_PREVIOUS: SECRET,
    })!;
    const res = await buildSessionResponse(
      { kind: "telegram", profile: { id: "7" } },
      { custody: rotating, policy: open },
    );
    expect(res.rotation?.previous.map((p) => p.publicKey)).toEqual([
      deriveTelegramNostrKey("7", SECRET).publicKey,
    ]);
  });

  it("maps sessions to custody subjects", () => {
    expect(
      custodialSubjectOf({
        kind: "key",
        pubkey: "ab".repeat(32),
        provider: "nostr",
      }),
    ).toBeNull();
    expect(
      custodialSubjectOf({
        kind: "custodial",
        provider: "oidc",
        subject: "iss|sub",
        profile: {},
      }),
    ).toEqual({ provider: "oidc", subject: "iss|sub" });
  });
});
