// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// Holons ID on this machine, one command:
//
//   pnpm dev:id
//
//   KronOS / KairOS ──/authorize──▶ Holons ID (apps/id, :5180) ──HMAC──▶ signer (:7791)
//     (their own dev servers)        email codes print HERE            the vault, JSON file
//
// - Signer: @holons/signer embedded, with SIGNER_ALLOW_RELEASE on (our own
//   apps get the account's key, sealed to the device). Its NIP-46 side needs
//   a relay, so an in-memory mini-relay runs beside it.
// - Email: the console transport. The six-digit code is printed below; no
//   mail leaves this machine.
// - Apps: KronOS (:5373) and KairOS (:5374) as they run with `pnpm dev`,
//   plus their phone shells. Override with HOLONS_APP_CLIENTS.
// - Google, Microsoft and Telegram appear only when their client ids are in
//   the root .env (AUTH_OIDC_*, TELEGRAM_OIDC_*), with this origin's
//   callbacks registered: /oidc/<id>/callback and /telegram/callback.
//
// Dev-only secrets and the vault live in ID_STATE_DIR (default .id-dev/,
// gitignored), so accounts survive a restart; ID_RESET=1 wipes them.
//
// - WhatsApp sign-in is off, as it needs a bot. ID_DEV_WHATSAPP=+39… turns
//   the page on with a stand-in master secret kept in ID_STATE_DIR; a script
//   then plays the bot by writing the confirmation to the relay below.
//
// Ports: ID_PORT (5180), ID_SIGNER_PORT (7791), ID_RELAY_PORT (7792).

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import { startRelay } from '../packages/holosphere/spike/mini-relay.js';

/** Is something listening on this port (on either loopback)? */
function portBusy(port) {
  const tryHost = (host) =>
    new Promise((done) => {
      const sock = net.connect({ port, host });
      sock.setTimeout(400);
      sock.once('connect', () => { sock.destroy(); done(true); });
      sock.once('timeout', () => { sock.destroy(); done(false); });
      sock.once('error', () => done(false));
    });
  return Promise.all([tryHost('127.0.0.1'), tryHost('::1')]).then((r) => r.some(Boolean));
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const idPort = Number(process.env.ID_PORT || 5180);
const signerPort = Number(process.env.ID_SIGNER_PORT || 7791);
const relayPort = Number(process.env.ID_RELAY_PORT || 7792);
const stateDir = path.resolve(root, process.env.ID_STATE_DIR || '.id-dev');

// Before anything is touched: another copy already running owns these ports
// AND the state folder. Starting over it (worse, ID_RESET over it) would
// pull its vault out from under it.
for (const [what, port] of [['Holons ID', idPort], ['its signer', signerPort], ['its relay', relayPort]]) {
  if (await portBusy(port)) {
    console.error(`[id] port ${port} (${what}) is in use: a dev Holons ID is probably running already. Stop it first, or start this one beside it with ID_PORT, ID_SIGNER_PORT, ID_RELAY_PORT and its own ID_STATE_DIR.`);
    process.exit(1);
  }
}

if (process.env.ID_RESET === '1') rmSync(stateDir, { recursive: true, force: true });
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const secretsFile = path.join(stateDir, 'secrets.json');
const hex32 = () => randomBytes(32).toString('hex');
let secrets = {};
try { secrets = JSON.parse(readFileSync(secretsFile, 'utf8')); } catch { /* first run */ }
for (const k of ['SIGNER_NSEC', 'SIGNER_API_SECRET', 'SIGNER_KEK_SECRET', 'AUTH_JWT_SECRET']) secrets[k] ||= hex32();
// A stand-in for the bots' master secret, so the chat sign-in can be tried
// here (ID_DEV_WHATSAPP below). Never a real deployment's.
const chatNumber = (process.env.ID_DEV_WHATSAPP || '').trim();
if (chatNumber) secrets.DEV_DERIVATION_SECRET ||= hex32();
writeFileSync(secretsFile, JSON.stringify(secrets, null, 2), { mode: 0o600 });

// The signer runs from its build, and reads core's: rebuild both when asked
// (ID_BUILD=1) or when there is none yet.
const signerDist = path.join(root, 'packages/signer/dist/index.js');
if (process.env.ID_BUILD === '1' || !existsSync(signerDist)) {
  const built = spawnSync('pnpm', ['--filter', '@holons/core', '--filter', '@holons/signer', 'build'], { cwd: root, stdio: 'inherit' });
  if (built.status !== 0) process.exit(built.status ?? 1);
}
const { signerConfigFromEnv, startSigner } = await import(signerDist);

const relay = await startRelay({ port: relayPort });
const relayUrl = `ws://127.0.0.1:${relayPort}`;
const signer = await startSigner(
  signerConfigFromEnv({
    SIGNER_NSEC: secrets.SIGNER_NSEC,
    SIGNER_API_SECRET: secrets.SIGNER_API_SECRET,
    SIGNER_KEK_SECRET: secrets.SIGNER_KEK_SECRET,
    SIGNER_RELAYS: relayUrl,
    SIGNER_STORE: 'json',
    SIGNER_STORE_DIR: path.join(stateDir, 'signer'),
    SIGNER_HTTP_PORT: String(signerPort),
    SIGNER_ALLOW_RELEASE: '1',
    HOLONS_TENANT_RELAY: 'shared',
    ...(chatNumber ? { SIGNER_LAZY_IMPORT: 'telegram,whatsapp', NOSTR_DERIVATION_SECRET: secrets.DEV_DERIVATION_SECRET } : {}),
  }),
  { log: (m) => console.log(`[id] signer: ${m}`) },
);

const clients =
  process.env.HOLONS_APP_CLIENTS ||
  JSON.stringify({
    kronos: { name: 'KronOS', redirects: ['http://localhost:5373/'], custody: 'device', firstParty: true },
    kairos: { name: 'KairOS', redirects: ['http://localhost:5374/'], custody: 'device', firstParty: true },
    // The phone shells: their verified https return (as deployed), and their
    // own scheme for a simulator build without one (ID_DEV_APP_SCHEMES below).
    'kronos-app': { name: 'KronOS', native: true, redirects: ['https://rigenerativa.it/app/kronos/auth', 'it.rigenerativa.kronos://auth'], custody: 'device', firstParty: true },
    'kairos-app': { name: 'KairOS', native: true, redirects: ['https://rigenerativa.it/app/kairos/auth', 'it.rigenerativa.kairos://auth'], custody: 'device', firstParty: true },
  });

const env = {
  ...process.env,
  ID_JWT_SECRET: secrets.AUTH_JWT_SECRET,
  ID_SESSION_STORE_PATH: path.join(stateDir, 'sessions.json'),
  EMAIL_TRANSPORT: process.env.EMAIL_TRANSPORT || 'console',
  ID_SIGNER_URL: signer.url,
  ID_SIGNER_API_SECRET: secrets.SIGNER_API_SECRET,
  ID_SIGNER_PUBKEY: signer.service.bunkerPubkey,
  HOLONS_APP_CLIENTS: clients,
  // The phone shells return through their own scheme here; a deploy refuses
  // that for an app that holds the key (auth-server clients.ts).
  ID_DEV_APP_SCHEMES: '1',
  ID_RELAYS: process.env.ID_RELAYS || relayUrl,
  // WhatsApp sign-in against a stand-in bot: confirmations are read from
  // the relay above, never from the deployment's.
  ...(chatNumber ? { WHATSAPP_LOGIN_NUMBER: chatNumber, HOLOSPHERE_RELAYS: relayUrl } : {}),
};
// Keys live in the signer: nothing is derived here.
delete env.NOSTR_DERIVATION_SECRET;
// The root .env may hold another server's: Holons ID has its own (above).
delete env.AUTH_JWT_SECRET;
delete env.SIGNER_API_SECRET;
delete env.SIGNER_URL;
delete env.AUTH_EMAIL_DOMAINS;

console.log(`[id] Holons ID     http://localhost:${idPort}/account   (codes print below)`);
console.log(`[id] apps          ${Object.keys(JSON.parse(clients)).join(', ')}`);
const web = spawn('pnpm', ['-F', 'holons-id', 'exec', 'vite', 'dev', '--port', String(idPort), '--strictPort'], { cwd: root, env, stdio: 'inherit', detached: true });

const stop = async (code = 0) => {
  // The whole group: pnpm's own child (vite) would otherwise outlive it and
  // keep the port, with a signer that is gone.
  try { process.kill(-web.pid, 'SIGTERM'); } catch { web.kill('SIGTERM'); }
  await Promise.allSettled([signer.close(), relay.close?.()]);
  process.exit(code);
};
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
web.on('exit', (code) => stop(code ?? 0));
