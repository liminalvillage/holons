// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// Local Business edition: a throwaway tenant relay + the web app in org mode.
//
//   pnpm dev:business
//
// - Relay: in-memory NIP-42 relay (AUTH required for REQ and EVENT, no
//   allow-list, so any signed-in key may connect). Data is lost on exit.
// - Signer: the tenant NIP-46 signer (@holons/signer), embedded, in-memory,
//   with throwaway bunker/KEK/API secrets. Users' keys live here; the
//   browser only ever holds a session client key.
// - Web: HOLONS_EDITION=org, its own namespace (never prod "Holons"),
//   email sign-in via the console transport — magic links are printed here.
//
// Ports: BUSINESS_WEB_PORT (default 5175), BUSINESS_RELAY_PORT (default 7779),
// BUSINESS_SIGNER_PORT (default 7790).

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startRelay } from '../packages/holosphere/spike/mini-relay.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webPort = Number(process.env.BUSINESS_WEB_PORT || 5175);
const relayPort = Number(process.env.BUSINESS_RELAY_PORT || 7779);
const relay = `ws://127.0.0.1:${relayPort}`;
const namespace = process.env.BUSINESS_NAMESPACE || 'HolonsBusinessLocal';
const tenant = process.env.BUSINESS_TENANT || 'local';

if (namespace === 'Holons') {
  console.error('Refusing to run the local Business edition on the production namespace "Holons".');
  process.exit(1);
}

await startRelay({ port: relayPort, auth: { read: true, write: true } });
console.log(`[business] tenant relay  ${relay}  (in-memory, NIP-42 AUTH)`);

// The signer runs from its build; build it (and core) once if missing.
const signerDist = path.join(root, 'packages/signer/dist/index.js');
if (!existsSync(signerDist)) {
  spawnSync('pnpm', ['--filter', '@holons/core', '--filter', '@holons/signer', 'build'], { cwd: root, stdio: 'inherit' });
}
const { signerConfigFromEnv, startSigner } = await import(signerDist);
const signerPort = Number(process.env.BUSINESS_SIGNER_PORT || 7790);
const signerEnv = {
  SIGNER_NSEC: randomBytes(32).toString('hex'),
  SIGNER_API_SECRET: randomBytes(32).toString('hex'),
  SIGNER_KEK_SECRET: randomBytes(32).toString('hex'),
  SIGNER_RELAYS: relay,
  SIGNER_STORE: 'memory',
  SIGNER_HTTP_PORT: String(signerPort),
};
const signer = await startSigner(signerConfigFromEnv(signerEnv), { log: (m) => console.log(`[business] signer: ${m}`) });

// Process env wins over the root .env (which points at prod), so every
// namespace/relay key is set explicitly here.
const env = {
  ...process.env,
  HOLONS_ENV: 'development',
  HOLONS_APP: namespace,
  VITE_HOLONS_APP: namespace,
  HOLONS_EDITION: 'org',
  VITE_HOLONS_EDITION: 'org',
  HOLONS_TENANT: tenant,
  VITE_HOLONS_TENANT: tenant,
  HOLOSPHERE_RELAYS: relay,
  VITE_HOLOSPHERE_RELAYS: relay,
  EMAIL_TRANSPORT: process.env.EMAIL_TRANSPORT || 'console',
  AUTH_SESSION_STORE: 'memory',
  AUTH_KEY_CUSTODY: 'signer',
  SIGNER_URL: signer.url,
  SIGNER_API_SECRET: signerEnv.SIGNER_API_SECRET,
  SIGNER_PUBKEY: signer.service.bunkerPubkey,
};
// Org custody never derives keys on the web server.
delete env.NOSTR_DERIVATION_SECRET;
delete env.HOLONS_ALLOW_PROD_WRITES;

console.log(`[business] web app       http://localhost:${webPort}  (sign-in links print below)`);
const web = spawn('pnpm', ['-F', 'holons-web', 'exec', 'vite', 'dev', '--port', String(webPort), '--strictPort'], {
  cwd: root,
  env,
  stdio: 'inherit',
});

const stop = (code = 0) => {
  web.kill('SIGTERM');
  process.exit(code);
};
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
web.on('exit', (code) => process.exit(code ?? 0));
