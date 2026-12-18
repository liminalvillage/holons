// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// One call that brings the whole signer up — standalone (`main.ts serve`)
// or embedded in a dev script (`scripts/dev-business.mjs`).

import type { Server } from 'node:http';
import { startBunker, type Bunker } from './bunker.js';
import type { SignerConfig } from './config.js';
import { startControlServer } from './http.js';
import { createSignerService, type SignerService } from './service.js';
import { createJsonFileStore, createMemoryStore, type SignerStore } from './store.js';

export interface RunningSigner {
  service: SignerService;
  bunker: Bunker;
  http: Server;
  /** The control API's base URL (SIGNER_URL for the web server). */
  url: string;
  close(): Promise<void>;
}

export async function startSigner(cfg: SignerConfig, opts: { store?: SignerStore; log?: (m: string) => void } = {}): Promise<RunningSigner> {
  const log = opts.log ?? ((m: string) => console.log(`[signer] ${m}`));
  const store = opts.store ?? (cfg.store.kind === 'json' ? createJsonFileStore(cfg.store.dir) : createMemoryStore());
  const service = createSignerService({
    store,
    custody: cfg.custody,
    bunkerSecretKey: cfg.bunkerSecretKey,
    relays: cfg.relays,
    policy: cfg.policy,
    importFrom: cfg.importFrom,
    importProviders: cfg.importProviders,
    allowRelease: cfg.allowRelease,
    keyCacheTtlMs: cfg.keyCacheTtlMs,
  });
  if (cfg.importFrom && cfg.importProviders) log(`SIGNER_LAZY_IMPORT: ${cfg.importProviders.join(', ')} sign-ins open their derived (legacy) key`);
  else if (cfg.importFrom) log('SIGNER_LAZY_IMPORT is on: unknown subjects get their derived (legacy) key — turn it off after the import');
  if (cfg.allowRelease) log('SIGNER_ALLOW_RELEASE is on: keys may leave for a person\'s own device (Holons ID)');
  const bunker = await startBunker({ service, bunkerSecretKey: cfg.bunkerSecretKey, relays: cfg.relays, relayPubkey: cfg.relayPubkey, log });
  const http = await startControlServer({ service, secret: cfg.apiSecret, port: cfg.httpPort, host: cfg.httpHost, log });
  const addr = http.address();
  const port = typeof addr === 'object' && addr ? addr.port : cfg.httpPort;
  const url = `http://${cfg.httpHost}:${port}`;
  log(`control API ${url}  SIGNER_PUBKEY=${service.bunkerPubkey}`);
  return {
    service,
    bunker,
    http,
    url,
    async close() {
      await bunker.close();
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
}
