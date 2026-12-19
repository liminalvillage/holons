// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Tests only: the signer's account calls, in memory. A brought key "opens"
// when its seal says "good". The real thing is @holons/signer, tested there.

import type { SignerAccount, SignerControlClient } from "@holons/core/auth";

export function fakeSigner(opts: { allowRelease?: boolean } = {}) {
  const accounts = new Map<string, SignerAccount>();
  const signIns = new Map<string, { account: string; linkedAt: number }>();
  const calls: string[] = [];
  let n = 0;
  // Valid x-only keys, so a DID can be made of them.
  const KEYS = [
    "124c0fa99407182ece5a24fad9b7f6674902fc422843d3128d38a0afbee0fdd2",
    "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
    "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9",
  ];
  const signer: Pick<
    SignerControlClient,
    | "resolveSignIn"
    | "accountOfKey"
    | "openAccount"
    | "linkSignIn"
    | "unlinkSignIn"
    | "signIns"
    | "release"
    | "authorize"
  > = {
    async resolveSignIn(signIn) {
      const row = signIns.get(signIn);
      return row ? (accounts.get(row.account) ?? null) : null;
    },
    async accountOfKey(pubkey) {
      return [...accounts.values()].find((a) => a.pubkey === pubkey) ?? null;
    },
    async openAccount({ signIn, key }) {
      calls.push(`open ${signIn}`);
      const have = signIns.get(signIn);
      if (have) {
        const a = accounts.get(have.account)!;
        if (key && key.pubkey !== a.pubkey)
          return { ok: false, reason: "exists" };
        return { ok: true, account: a.account, pubkey: a.pubkey, created: false };
      }
      if (key && key.sealed !== "good") return { ok: false, reason: "bad-key" };
      if (key && [...accounts.values()].some((a) => a.pubkey === key.pubkey))
        return { ok: false, reason: "key-taken" };
      const a: SignerAccount = {
        account: `account:${(n + 1).toString(16).padStart(32, "0")}`,
        pubkey: key?.pubkey ?? KEYS[n % KEYS.length],
        status: "active",
      };
      n++;
      accounts.set(a.account, a);
      signIns.set(signIn, { account: a.account, linkedAt: 1000 + n });
      return { ok: true, account: a.account, pubkey: a.pubkey, created: true };
    },
    async linkSignIn(account, signIn) {
      calls.push(`link ${signIn}`);
      if (!accounts.has(account)) return { ok: false, reason: "unknown-account" };
      const have = signIns.get(signIn);
      if (have)
        return have.account === account
          ? { ok: true }
          : { ok: false, reason: "taken" };
      signIns.set(signIn, { account, linkedAt: 2000 + signIns.size });
      return { ok: true };
    },
    async unlinkSignIn(account, signIn) {
      if (signIns.get(signIn)?.account !== account)
        return { ok: false, reason: "not-linked" };
      if ([...signIns.values()].filter((r) => r.account === account).length < 2)
        return { ok: false, reason: "last" };
      signIns.delete(signIn);
      return { ok: true };
    },
    async signIns(account) {
      return [...signIns]
        .filter(([, r]) => r.account === account)
        .map(([signIn, r]) => ({ signIn, linkedAt: r.linkedAt }));
    },
    async release({ subject, clientPubkey }) {
      calls.push(`release ${subject} → ${clientPubkey}`);
      if (opts.allowRelease === false) throw new Error("signer: release is off");
      const a = accounts.get(subject);
      if (!a || a.status !== "active") throw new Error("signer: unknown subject");
      return { pubkey: a.pubkey, sealed: `sealed(${a.pubkey})→${clientPubkey}` };
    },
    async authorize({ subject, clientPubkey }) {
      calls.push(`authorize ${subject} → ${clientPubkey}`);
      const a = accounts.get(subject);
      if (!a) throw new Error("signer: unknown subject");
      return {
        pubkey: a.pubkey,
        bunker: `bunker://${"c".repeat(64)}?relay=wss%3A%2F%2Fr&secret=s`,
        expiresAt: 9_000_000_000,
      };
    },
  };
  return { signer, accounts, signIns, calls };
}
