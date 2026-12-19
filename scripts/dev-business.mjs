// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// Local Business edition in its deployed shape, one command:
//
//   pnpm dev            (alias: pnpm dev:business)
//
//   browser ──ws──▶ auth-gateway (NIP-42 + NIP-43 membership, :7779)
//      │                 │
//      │                 ▼
//      │           mini-relay (strfry stand-in, 127.0.0.1 only, in-memory)
//      │
//      └── sign-in ──▶ Holons ID (scripts/dev-id.mjs, :5176) ── its own signer
//                      the key comes back to the browser
//
// - Relay: deploy/relay/auth-gateway.mjs in front of an in-memory mini-relay
//   (strfry is not needed locally). Members = bootstrap (the first owner,
//   the relay key) + seats in `_members` logs of holons a bootstrap key
//   founded + NIP-43 joins. Relay data is lost on exit, so the membership
//   state is reset on every start.
// - Sign-in: a Holons ID of its own (dev-id.mjs, state in
//   BUSINESS_STATE_DIR/id), which knows this web app as client "business".
//   Email codes print here. The key comes to the browser; the web server
//   holds none.
// - Web: the org edition (the web app always is), its own namespace (never
//   prod "Holons").
//
// Dev-only secrets (relay key, Holons ID's) are generated once into
// BUSINESS_STATE_DIR (default .business-dev/, gitignored) so identities
// survive a restart; BUSINESS_RESET=1 wipes that directory.
//
// The first owner is BUSINESS_ADMIN_EMAIL (default admin@example.test): its
// account is opened in Holons ID's vault at start and its key listed in
// bootstrap.txt, so it can found the organization. Everyone else joins
// through an invite (NIP-43 claim) and is seated by the owner.
//
// Tiers: BUSINESS_TIER=private (default) is the shape above. BUSINESS_TIER=shared
// is the SHARED tier: a plain open mini-relay on the relay port (no gateway, no
// NIP-42/43) and the web app with HOLONS_TENANT_RELAY=shared. Records are
// still sealed; metadata is visible on that relay, as it would be on
// relay.holons.io (never contacted here).
//
// Ports: BUSINESS_WEB_PORT (5175), BUSINESS_RELAY_PORT (7779, the gateway),
// BUSINESS_ID_PORT (5176) with its signer and relay on BUSINESS_ID_PORT+2621
// and +2622 (7797, 7798).

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startRelay } from '../packages/holosphere/spike/mini-relay.js';
import { startGateway } from '../deploy/relay/auth-gateway.mjs';
import { loadKeyList } from '../deploy/relay/policy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// `ws` is a dependency of packages/holosphere, not of the workspace root.
const { WebSocket, WebSocketServer } = createRequire(path.join(root, 'packages/holosphere/package.json'))('ws');
const webPort = Number(process.env.BUSINESS_WEB_PORT || 5175);
const relayPort = Number(process.env.BUSINESS_RELAY_PORT || 7779);
const idPort = Number(process.env.BUSINESS_ID_PORT || 5176);
const idSignerPort = idPort + 2621;
const idRelayPort = idPort + 2622;
const relay = `ws://127.0.0.1:${relayPort}`;
const namespace = process.env.BUSINESS_NAMESPACE || 'HolonsBusinessLocal';
const tenant = process.env.BUSINESS_TENANT || 'local';
const adminEmail = String(process.env.BUSINESS_ADMIN_EMAIL || 'admin@example.test').trim().toLowerCase();
const tier = String(process.env.BUSINESS_TIER || 'private').trim().toLowerCase();
if (!['private', 'shared'].includes(tier)) {
  console.error(`BUSINESS_TIER must be "private" or "shared" (got "${tier}").`);
  process.exit(1);
}
const shared = tier === 'shared';
const stateDir = path.resolve(root, process.env.BUSINESS_STATE_DIR || '.business-dev');

if (namespace === 'Holons') {
  console.error('Refusing to run the local Business edition on the production namespace "Holons".');
  process.exit(1);
}

// ---- dev-only secrets, generated once --------------------------------------

if (process.env.BUSINESS_RESET === '1') rmSync(stateDir, { recursive: true, force: true });
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const secretsFile = path.join(stateDir, 'secrets.json');
const hex32 = () => randomBytes(32).toString('hex');
let secrets = {};
try { secrets = JSON.parse(readFileSync(secretsFile, 'utf8')); } catch { /* first run */ }
for (const k of ['RELAY_SECRET']) secrets[k] ||= hex32();
writeFileSync(secretsFile, JSON.stringify(secrets, null, 2), { mode: 0o600 });

// ---- Holons ID (its own, with its own signer) -------------------------------

const idDir = path.join(stateDir, 'id');
const idUrl = `http://localhost:${idPort}`;
const id = spawn('node', [path.join(root, 'scripts/dev-id.mjs')], {
  cwd: root,
  env: {
    ...process.env,
    ID_PORT: String(idPort),
    ID_SIGNER_PORT: String(idSignerPort),
    ID_RELAY_PORT: String(idRelayPort),
    ID_STATE_DIR: idDir,
    HOLONS_APP_CLIENTS: JSON.stringify({
      business: { name: 'Holons Business', redirects: [`http://localhost:${webPort}/`], custody: 'device', firstParty: true },
    }),
  },
  stdio: 'inherit',
});

/** Wait until something answers on `url` (or Holons ID has exited). */
async function answers(url, what) {
  for (let i = 0; i < 240; i++) {
    if (id.exitCode !== null) throw new Error(`Holons ID exited (${id.exitCode}) before ${what} answered`);
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`${what} did not start (${url})`);
}

// The first owner: the account Holons ID opens for that address, so signing
// in there by email gives the browser this very key.
await answers(`http://127.0.0.1:${idSignerPort}/`, "Holons ID's signer");
const { createSignerControlClient } = await import(path.join(root, 'packages/core/dist/auth/index.js'));
const idSecrets = JSON.parse(readFileSync(path.join(idDir, 'secrets.json'), 'utf8'));
const vault = createSignerControlClient({ url: `http://127.0.0.1:${idSignerPort}`, secret: idSecrets.SIGNER_API_SECRET });
const opened = await vault.openAccount({ signIn: `email:${adminEmail}` });
if (!opened.ok) throw new Error(`Holons ID would not open ${adminEmail}: ${opened.reason}`);
const admin = { pubkey: opened.pubkey };

// ---- relay: mini-relay behind the NIP-42/NIP-43 gateway (private), or open (shared)

let upstream;
let gateway = null;
if (shared) {
  // The open community-relay shape: nothing in front of the relay.
  upstream = await startRelay({ port: relayPort });
  console.log(`[business] SHARED tier   ${relay}  (plain open mini-relay, in-memory; no gateway, no NIP-42/43)`);
  console.log(`[business] first owner   ${adminEmail} → ${admin.pubkey} (no bootstrap list on a shared relay)`);
} else {
  upstream = await startRelay({ port: 0 });
  const bootstrapFile = path.join(stateDir, 'bootstrap.txt');
  writeFileSync(
    bootstrapFile,
    `# Generated by scripts/dev-business.mjs — the first owner (${adminEmail}).\n${admin.pubkey}\n`,
  );
  const membershipFile = path.join(stateDir, 'membership.json');
  rmSync(membershipFile, { force: true }); // the in-memory relay starts empty
  gateway = await startGateway({
    deps: { WebSocket, WebSocketServer },
    port: relayPort,
    host: '127.0.0.1',
    upstream: upstream.url,
    relayUrl: relay,
    relaySecret: secrets.RELAY_SECRET,
    bootstrap: () => loadKeyList(bootstrapFile),
    stateFile: membershipFile,
    namespace,
    name: `Holons Business (${tenant}, local)`,
  });
  await gateway.ready();
  console.log(`[business] tenant relay  ${relay}  (NIP-42/NIP-43 gateway → mini-relay ${upstream.url}, in-memory)`);
  console.log(`[business] relay key     ${gateway.relayPubkey}`);
  console.log(`[business] first owner   ${adminEmail} → ${admin.pubkey}`);
}

// ---- web app ----------------------------------------------------------------

// Process env wins over the root .env (which points at prod), so every
// namespace/relay key is set explicitly here.
const env = {
  ...process.env,
  HOLONS_ENV: 'development',
  HOLONS_APP: namespace,
  VITE_HOLONS_APP: namespace,
  HOLONS_TENANT: tenant,
  VITE_HOLONS_TENANT: tenant,
  HOLOSPHERE_RELAYS: relay,
  VITE_HOLOSPHERE_RELAYS: relay,
  HOLONS_TENANT_RELAY: tier,
  VITE_HOLONS_TENANT_RELAY: tier,
  VITE_HOLONS_ID_URL: idUrl,
  // Sessions need a secret; the root .env's, else one for this machine.
  AUTH_JWT_SECRET: process.env.AUTH_JWT_SECRET || (secrets.AUTH_JWT_SECRET ||= hex32()),
};
writeFileSync(secretsFile, JSON.stringify(secrets, null, 2), { mode: 0o600 });
// The root .env points at prod: no writes there, and no prod derivation.
delete env.NOSTR_DERIVATION_SECRET;
delete env.HOLONS_ALLOW_PROD_WRITES;

await answers(`${idUrl}/config?client_id=business`, 'Holons ID');
console.log(`[business] web app       http://localhost:${webPort}  (Continue with Holons ID as ${adminEmail}; codes print above)`);
const web = spawn('pnpm', ['-F', 'holons-web', 'exec', 'vite', 'dev', '--port', String(webPort), '--strictPort'], {
  cwd: root,
  env,
  stdio: 'inherit',
});

const stop = async (code = 0) => {
  web.kill('SIGTERM');
  id.kill('SIGTERM');
  await Promise.allSettled([gateway?.close(), upstream.close?.()]);
  process.exit(code);
};
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
web.on('exit', (code) => stop(code ?? 0));
id.on('exit', (code) => {
  if (code) console.error(`[business] Holons ID exited (${code})`);
  void stop(code ?? 0);
});
