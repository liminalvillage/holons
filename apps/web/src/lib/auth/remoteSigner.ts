// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Signer custody (org edition), browser side. The user's key stays in the
// tenant NIP-46 signer; this tab holds only a CLIENT key:
//
//   1. make a fresh client key (kept in sessionStorage for reloads of this
//      tab only — never localStorage, never the user key);
//   2. POST /api/auth/signer {clientPubkey} → a single-use bunker:// URL;
//   3. connect over kind 24133 (core `remoteSignerFromBunker`, nostr-tools
//      BunkerSigner) and hand the resulting RemoteSigner to HoloSphere.
//
// Logout sends the client pubkey to DELETE /api/auth/session so the signer
// revokes it, then forgets the key here (NIP-46: clients delete their key).

import { apiFetch } from "$lib/native/api";
import { browser } from "$app/environment";
import { schnorr } from "@noble/curves/secp256k1";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import {
  remoteSignerFromBunker,
  type RemoteSigner,
} from "@holons/core/holosphere";

const STORAGE_KEY = "holons_signer_client";

interface StoredClient {
  sk: string;
  /** bunker pointer without its (spent) secret. */
  bunker: string;
  pubkey: string;
}

function readStored(): StoredClient | null {
  if (!browser) return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const v = raw ? (JSON.parse(raw) as StoredClient) : null;
    return v && /^[0-9a-f]{64}$/.test(v.sk) ? v : null;
  } catch {
    return null;
  }
}

function writeStored(v: StoredClient | null) {
  if (!browser) return;
  try {
    if (v) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(v));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage blocked: the session still works for this page */
  }
}

/** The pubkey of this tab's client key, if any (sent with logout so the signer revokes it). */
export function sessionClientPubkey(): string | null {
  const v = readStored();
  return v ? bytesToHex(schnorr.getPublicKey(hexToBytes(v.sk))) : null;
}

/** Forget this tab's client key (after logout). */
export function forgetSessionClient(): void {
  writeStored(null);
}

function withoutSecret(bunker: string): string {
  const [head, query = ""] = bunker.split("?");
  const q = new URLSearchParams(query);
  q.delete("secret");
  return `${head}?${q.toString()}`;
}

/**
 * Connect this tab to the tenant signer as `expectPubkey` (the session's
 * user pubkey). Reuses the tab's connected client key after a reload, and
 * authorizes a fresh one when it was revoked, expired or never existed.
 */
export async function connectSessionSigner(
  expectPubkey: string,
): Promise<RemoteSigner> {
  const stored = readStored();
  if (stored && stored.pubkey === expectPubkey) {
    try {
      return await remoteSignerFromBunker({
        bunker: stored.bunker,
        clientSecretKey: hexToBytes(stored.sk),
        connected: true,
        expectPubkey,
      });
    } catch {
      writeStored(null); // revoked or expired: authorize a new one
    }
  }
  const sk = schnorr.utils.randomPrivateKey();
  const clientPubkey = bytesToHex(schnorr.getPublicKey(sk));
  const res = await apiFetch("/api/auth/signer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientPubkey }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    bunker?: string;
    pubkey?: string;
    error?: string;
  };
  if (!res.ok || !body.bunker)
    throw new Error(body.error || "The signer did not authorize this device.");
  const signer = await remoteSignerFromBunker({
    bunker: body.bunker,
    clientSecretKey: sk,
    expectPubkey,
  });
  writeStored({
    sk: bytesToHex(sk),
    bunker: withoutSecret(body.bunker),
    pubkey: expectPubkey,
  });
  return signer;
}
