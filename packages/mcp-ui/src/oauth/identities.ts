// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// One live identity per OAuth grant: the NIP-46 connection to the user's
// signer and the HoloSphere that signs through it. Every MCP session opened
// with the grant's tokens shares it. When the last session closes it is kept
// a few minutes for the next one, then closed; a revoked grant closes at once.
import type { RemoteSigner } from '@holons/core/holosphere';
import { remoteSignerFromBunker } from '@holons/core/holosphere';
import type { Grant } from './store.js';

export interface GrantIdentity {
  pubkey: string;
  signer: RemoteSigner;
  holosphere: any;
}

export interface IdentityPoolOptions {
  /** Build the user's HoloSphere around their signer. */
  build: (signer: RemoteSigner) => Promise<any>;
  /** Reconnect to the grant's signer (no connect handshake: the key already connected). */
  resume?: (grant: Grant) => Promise<RemoteSigner & { close?: () => Promise<void> }>;
  /** How long an unused identity stays open (ms). Default 5 minutes. */
  idleMs?: number;
  /** How long the signer gets to answer when a grant is resumed (ms). Default 20 s. */
  resumeTimeoutMs?: number;
}

interface Entry {
  ready: Promise<GrantIdentity & { close: () => Promise<void> }>;
  users: number;
  timer?: ReturnType<typeof setTimeout>;
}

export const resumeGrantSigner = async (grant: Grant) =>
  remoteSignerFromBunker({
    bunker: { pubkey: grant.signerPubkey, relays: grant.relays, secret: null },
    clientSecretKey: Uint8Array.from(Buffer.from(grant.clientSecretKey, 'hex')),
    connected: true,
    expectPubkey: grant.pubkey,
  });

export class IdentityPool {
  private readonly entries = new Map<string, Entry>();
  private readonly idleMs: number;
  private readonly resume: NonNullable<IdentityPoolOptions['resume']>;

  constructor(private readonly opts: IdentityPoolOptions) {
    this.idleMs = opts.idleMs ?? 5 * 60_000;
    this.resume = opts.resume ?? resumeGrantSigner;
  }

  /** Take the grant's identity for one session; call `release` when the session ends. */
  async acquire(grant: Grant): Promise<GrantIdentity> {
    let e = this.entries.get(grant.id);
    if (!e) {
      const ready = (async () => {
        // An offline signer must fail the session, not hang it and every later one.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const signer = await Promise.race([
          this.resume(grant).finally(() => clearTimeout(timer)),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('The signer did not answer in time')), this.opts.resumeTimeoutMs ?? 20_000);
          }),
        ]);
        if (signer.pubkey !== grant.pubkey) throw new Error('The signer answers for a different key than this grant');
        const holosphere = await this.opts.build(signer);
        return {
          pubkey: grant.pubkey,
          signer,
          holosphere,
          close: async () => {
            await holosphere?.close?.().catch?.(() => {});
            await signer.close?.().catch(() => {});
          },
        };
      })();
      e = { ready, users: 0 };
      this.entries.set(grant.id, e);
      // A failed connection is not cached: the next session tries again.
      ready.catch(() => {
        if (this.entries.get(grant.id) === e) this.entries.delete(grant.id);
      });
    }
    e.users++;
    if (e.timer) clearTimeout(e.timer);
    e.timer = undefined;
    try {
      const { pubkey, signer, holosphere } = await e.ready;
      return { pubkey, signer, holosphere };
    } catch (err) {
      e.users--;
      throw err;
    }
  }

  release(grantId: string): void {
    const e = this.entries.get(grantId);
    if (!e || --e.users > 0) return;
    e.timer = setTimeout(() => void this.close(grantId), this.idleMs);
    e.timer.unref?.();
  }

  /** Close the grant's identity now (the grant was revoked). */
  async close(grantId: string): Promise<void> {
    const e = this.entries.get(grantId);
    if (!e) return;
    this.entries.delete(grantId);
    if (e.timer) clearTimeout(e.timer);
    await e.ready.then((id) => id.close()).catch(() => {});
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.close(id)));
  }

  size(): number {
    return this.entries.size;
  }
}
