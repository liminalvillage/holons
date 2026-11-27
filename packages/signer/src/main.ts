#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
//   holons-signer serve                 run the bunker + control API (env: see config.ts)
//   holons-signer keygen                print a fresh bunker key (SIGNER_NSEC) and its pubkey
//   holons-signer import <subjects.txt> migrate derived keys (needs NOSTR_DERIVATION_SECRET once)
//   holons-signer verify-audit          check the audit log's hash chain

import { readFileSync } from 'node:fs';
import { getPublicKey } from 'nostr-tools/pure';
import { hexToBytes } from '@noble/hashes/utils';
import { createSecretCustody } from '@holons/core/auth';
import { signerConfigFromEnv } from './config.js';
import { importDerivedSubjects, parseSubjectList } from './migrate.js';
import { startSigner } from './run.js';
import { createSignerService, newBunkerKeyHex } from './service.js';
import { createJsonFileStore, createMemoryStore, verifyAuditChain } from './store.js';

async function main(argv: string[]) {
  const cmd = argv[0];
  const env = process.env as Record<string, string | undefined>;
  if (cmd === 'keygen') {
    const hex = newBunkerKeyHex();
    console.log(`SIGNER_NSEC=${hex}\nSIGNER_PUBKEY=${getPublicKey(hexToBytes(hex))}`);
    return;
  }
  const cfg = signerConfigFromEnv(env);
  if (cmd === 'serve') {
    const s = await startSigner(cfg);
    const stop = () => s.close().finally(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }
  const store = cfg.store.kind === 'json' ? createJsonFileStore(cfg.store.dir) : createMemoryStore();
  if (cmd === 'import') {
    const file = argv[1];
    if (!file) throw new Error('usage: holons-signer import <subjects.txt>');
    if (!env.NOSTR_DERIVATION_SECRET) throw new Error('import needs NOSTR_DERIVATION_SECRET (this one run only)');
    const service = createSignerService({ store, custody: cfg.custody, bunkerSecretKey: cfg.bunkerSecretKey, relays: cfg.relays });
    const report = await importDerivedSubjects(service, createSecretCustody({ secret: env.NOSTR_DERIVATION_SECRET }), parseSubjectList(readFileSync(file, 'utf8')));
    console.log(JSON.stringify({ imported: report.imported.length, unchanged: report.unchanged.length, conflict: report.conflict, failed: report.failed }, null, 2));
    if (report.failed.length) process.exitCode = 1;
    return;
  }
  if (cmd === 'verify-audit') {
    const entries = await store.readAudit();
    const broken = verifyAuditChain(entries);
    console.log(broken === -1 ? `audit chain intact (${entries.length} entries)` : `audit chain BROKEN at entry ${broken + 1}`);
    if (broken !== -1) process.exitCode = 1;
    return;
  }
  throw new Error('usage: holons-signer serve | keygen | import <subjects.txt> | verify-audit');
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`[signer] ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
