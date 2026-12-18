// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import {
  createMemoryRevocationStore,
  deriveNostrKeyFromEntropy,
  passkeySignIn,
  signPasskeyLink,
  signPasskeyOpen,
} from "@holons/core/auth";
import { parseAppClients } from "./clients.js";
import { linkPasskey, openWithPasskey } from "./passkey.js";
import { fakeSigner } from "./test-signer.js";

const LINK = "https://id.example.org/passkey/link";
const OPEN = "https://id.example.org/passkey/open";
const DEVICE = "e".repeat(64);
const NOW = 1_800_000_000;

const clients = parseAppClients(
  JSON.stringify({
    kronos: {
      name: "KronOS",
      redirects: ["https://kronos.example.org/"],
      custody: "device",
      firstParty: true,
    },
    notes: { name: "Notes", redirects: ["https://notes.example/cb"] },
  }),
);

/** A fresh key pair (hex). */
const newKey = () => deriveNostrKeyFromEntropy(randomBytes(32), "passkey");
type Key = ReturnType<typeof newKey>;

/** An account opened by email whose key is `sk`'s, and a passkey's key. */
async function setup() {
  const fake = fakeSigner();
  const accountKey = newKey();
  const passkeyKey = newKey();
  const accountPk = accountKey.publicKey;
  const passkeyPk = passkeyKey.publicKey;
  const opened = await fake.signer.openAccount({
    signIn: "email:ada@example.org",
    key: { pubkey: accountPk, sealed: "good" },
  });
  if (!opened.ok) throw new Error("setup");
  const store = createMemoryRevocationStore();
  /** The two proofs; `account`/`passkey` put another signer in that place. */
  const link = (over: { now?: number; account?: Key; passkey?: Key; names?: Key } = {}) => {
    const a = over.account ?? accountKey;
    const k = over.passkey ?? passkeyKey;
    return signPasskeyLink(
      {
        url: LINK,
        accountPubkey: (over.names ?? a).publicKey,
        passkeyPubkey: k.publicKey,
      },
      { account: a.privateKey, passkey: k.privateKey },
      over.now ?? NOW,
    );
  };
  const open = (over: { now?: number; clientId?: string; device?: string; key?: Key } = {}) =>
    signPasskeyOpen(
      {
        url: OPEN,
        clientId: over.clientId ?? "kronos",
        clientPubkey: over.device ?? DEVICE,
      },
      (over.key ?? passkeyKey).privateKey,
      over.now ?? NOW,
    );
  const deps = { signer: fake.signer, store, now: NOW };
  return { ...fake, account: opened.account, accountPk, passkeyPk, accountKey, passkeyKey, link, open, deps };
}

describe("linkPasskey", () => {
  it("adds the passkey to the account whose key co-signed", async () => {
    const s = await setup();
    const res = await linkPasskey(s.link(), { ...s.deps, url: LINK });
    expect(res).toEqual({ status: 200, body: { ok: true, already: false } });
    expect(await s.signer.resolveSignIn(passkeySignIn(s.passkeyPk))).toMatchObject({
      account: s.account,
    });
  });

  it("says so when it was linked already, with fresh proofs", async () => {
    const s = await setup();
    await linkPasskey(s.link(), { ...s.deps, url: LINK });
    const again = await linkPasskey(s.link({ now: NOW + 1 }), { ...s.deps, url: LINK });
    expect(again.body).toEqual({ ok: true, already: true });
  });

  it("takes each proof once", async () => {
    const s = await setup();
    const proofs = s.link();
    await linkPasskey(proofs, { ...s.deps, url: LINK });
    const replay = await linkPasskey(proofs, { ...s.deps, url: LINK });
    expect(replay.status).toBe(401);
  });

  it("refuses when either side did not sign", async () => {
    const s = await setup();
    const stranger = newKey();
    // The account's key names the passkey, but another key signs in its place.
    const forgedPasskey = s.link();
    forgedPasskey.passkey = s.link({ passkey: stranger }).passkey;
    expect((await linkPasskey(forgedPasskey, { ...s.deps, url: LINK })).status).toBe(401);
    // The passkey names the account, but another key signs in the account's place.
    const forgedAccount = s.link();
    forgedAccount.account = s.link({ account: stranger }).account;
    expect((await linkPasskey(forgedAccount, { ...s.deps, url: LINK })).status).toBe(401);
    expect(await s.signer.resolveSignIn(passkeySignIn(s.passkeyPk))).toBeNull();
  });

  it("refuses proofs made for another address, or too old", async () => {
    const s = await setup();
    expect((await linkPasskey(s.link(), { ...s.deps, url: OPEN })).status).toBe(401);
    expect((await linkPasskey(s.link({ now: NOW - 3600 }), { ...s.deps, url: LINK })).status).toBe(401);
  });

  it("refuses a key that is no account's", async () => {
    const s = await setup();
    const res = await linkPasskey(s.link({ account: newKey() }), { ...s.deps, url: LINK });
    expect(res).toEqual({ status: 404, body: { error: "unknown_account" } });
  });

  it("refuses a passkey that already opens another account", async () => {
    const s = await setup();
    await linkPasskey(s.link(), { ...s.deps, url: LINK });
    const other = newKey();
    await s.signer.openAccount({
      signIn: "email:bob@example.org",
      key: { pubkey: other.publicKey, sealed: "good" },
    });
    const res = await linkPasskey(s.link({ account: other, now: NOW + 1 }), { ...s.deps, url: LINK });
    expect(res).toEqual({ status: 409, body: { error: "passkey_taken" } });
  });

  it("refuses a passkey whose own key is an account", async () => {
    const s = await setup();
    await s.signer.openAccount({
      signIn: "email:pk@example.org",
      key: { pubkey: s.passkeyPk, sealed: "good" },
    });
    const res = await linkPasskey(s.link(), { ...s.deps, url: LINK });
    expect(res).toEqual({ status: 409, body: { error: "passkey_is_account" } });
  });
});

describe("openWithPasskey", () => {
  const linked = async () => {
    const s = await setup();
    await linkPasskey(s.link(), { ...s.deps, url: LINK });
    return { ...s, deps: { ...s.deps, url: OPEN, clients } };
  };

  it("hands the account's key to the device that asked, sealed", async () => {
    const s = await linked();
    const res = await openWithPasskey(
      { proof: s.open(), client_id: "kronos", client_pubkey: DEVICE },
      s.deps,
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      custody: "device",
      pubkey: s.accountPk,
      sealed_key: `sealed(${s.accountPk})→${DEVICE}`,
    });
    expect(String(res.body.did)).toMatch(/^did:nostr:/);
  });

  it("answers unknown for a passkey that opens no account", async () => {
    const s = await linked();
    const res = await openWithPasskey(
      { proof: s.open({ key: newKey() }), client_id: "kronos", client_pubkey: DEVICE },
      s.deps,
    );
    expect(res).toEqual({ status: 404, body: { error: "unknown_passkey" } });
    expect(s.calls.some((c) => c.startsWith("release"))).toBe(false);
  });

  it("takes a proof once, and only for the device key it names", async () => {
    const s = await linked();
    const proof = s.open();
    const other = "d".repeat(64);
    // Sent on with another device key: the signature does not cover it.
    expect(
      (await openWithPasskey({ proof, client_id: "kronos", client_pubkey: other }, s.deps)).status,
    ).toBe(401);
    expect(
      (await openWithPasskey({ proof, client_id: "kronos", client_pubkey: DEVICE }, s.deps)).status,
    ).toBe(200);
    expect(
      (await openWithPasskey({ proof, client_id: "kronos", client_pubkey: DEVICE }, s.deps)).status,
    ).toBe(401);
  });

  it("refuses an app that does not hold the key itself, and an unknown one", async () => {
    const s = await linked();
    for (const id of ["notes", "nobody"]) {
      const res = await openWithPasskey(
        { proof: s.open({ clientId: id }), client_id: id, client_pubkey: DEVICE },
        s.deps,
      );
      expect(res).toEqual({ status: 400, body: { error: "invalid_client" } });
    }
  });

  it("refuses an old proof and one made for another address", async () => {
    const s = await linked();
    expect(
      (await openWithPasskey({ proof: s.open({ now: NOW - 3600 }), client_id: "kronos", client_pubkey: DEVICE }, s.deps)).status,
    ).toBe(401);
    expect(
      (await openWithPasskey({ proof: s.open(), client_id: "kronos", client_pubkey: DEVICE }, { ...s.deps, url: LINK })).status,
    ).toBe(401);
  });

  it("refuses a suspended account", async () => {
    const s = await linked();
    s.accounts.get(s.account)!.status = "suspended";
    const res = await openWithPasskey(
      { proof: s.open(), client_id: "kronos", client_pubkey: DEVICE },
      s.deps,
    );
    expect(res).toEqual({ status: 403, body: { error: "access_denied" } });
  });
});
