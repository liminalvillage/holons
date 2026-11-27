// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// Local Business edition in its deployed shape, one command:
//
//   pnpm dev:business
//
//   browser ──ws──▶ auth-gateway (NIP-42 + NIP-43 membership, :7779)
//                        │                         ▲ NIP-46 (24133)
//                        ▼                         │
//                  mini-relay (strfry stand-in,  signer (@holons/signer,
//                  127.0.0.1 only, in-memory)    bunker + control API :7790)
//                                                  ▲ HMAC control API
//   web app (org edition, :5175) ──────────────────┘
//
// - Relay: deploy/relay/auth-gateway.mjs in front of an in-memory mini-relay
//   (strfry is not needed locally). Members = bootstrap (the first owner,
//   the relay key, the signer) + seats in `_members` logs of holons a
//   bootstrap key founded + NIP-43 joins. Relay data is lost on exit, so
//   the membership state is reset on every start.
// - Signer: the tenant NIP-46 signer, embedded, JSON-file store. Users'
//   keys live there; the browser only ever holds a per-tab client key.
// - Web: HOLONS_EDITION=org, its own namespace (never prod "Holons"), email
//   sign-in via the console transport — magic links are printed here.
//
// Dev-only secrets (relay key, bunker key, control-API secret, KEK) are
// generated once into BUSINESS_STATE_DIR (default .business-dev/, gitignored)
// so identities survive a restart; BUSINESS_RESET=1 wipes that directory.
//
// The first owner is BUSINESS_ADMIN_EMAIL (default admin@example.test): its
// signer key is provisioned at start and listed in bootstrap.txt, so it can
// found the organization. Everyone else joins through an invite (NIP-43
// claim) and is seated by the owner.
//
// Tiers: BUSINESS_TIER=private (default) is the shape above. BUSINESS_TIER=shared
// is the SHARED tier: a plain open mini-relay on the relay port (no gateway, no
// NIP-42/43), the same signer (its NIP-43 removal follower off) and the web
// app with HOLONS_TENANT_RELAY=shared. Records are still sealed; metadata is
// visible on that relay, as it would be on relay.holons.io (never contacted
// here). Offboarding goes through the web admin -> signer control API.
//
// Ports: BUSINESS_WEB_PORT (5175), BUSINESS_RELAY_PORT (7779, the gateway),
// BUSINESS_SIGNER_PORT (7790).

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
const signerPort = Number(process.env.BUSINESS_SIGNER_PORT || 7790);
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
for (const k of ['RELAY_SECRET', 'SIGNER_NSEC', 'SIGNER_API_SECRET', 'SIGNER_KEK_SECRET']) secrets[k] ||= hex32();
writeFileSync(secretsFile, JSON.stringify(secrets, null, 2), { mode: 0o600 });

// ---- signer (built once if missing) -----------------------------------------

const signerDist = path.join(root, 'packages/signer/dist/index.js');
if (!existsSync(signerDist)) {
  spawnSync('pnpm', ['--filter', '@holons/core', '--filter', '@holons/signer', 'build'], { cwd: root, stdio: 'inherit' });
}
const { signerConfigFromEnv, startSigner } = await import(signerDist);
const signerEnv = {
  SIGNER_NSEC: secrets.SIGNER_NSEC,
  SIGNER_API_SECRET: secrets.SIGNER_API_SECRET,
  SIGNER_KEK_SECRET: secrets.SIGNER_KEK_SECRET,
  SIGNER_RELAYS: relay,
  SIGNER_STORE: 'json',
  SIGNER_STORE_DIR: path.join(stateDir, 'signer'),
  SIGNER_HTTP_PORT: String(signerPort),
  ...(shared ? { HOLONS_TENANT_RELAY: 'shared' } : {}),
};
const signerCfg = signerConfigFromEnv(signerEnv);

// The bunker connects to the gateway, so the relay comes first; but the
// gateway's bootstrap names the signer and the first owner, whose keys the
// signer's store holds. The service alone (no bunker yet) answers that.
const { createSignerService, createJsonFileStore } = await import(signerDist);
const signerStore = createJsonFileStore(signerEnv.SIGNER_STORE_DIR);
const provisioning = createSignerService({
  store: signerStore,
  custody: signerCfg.custody,
  bunkerSecretKey: signerCfg.bunkerSecretKey,
  relays: signerCfg.relays,
});
const admin = await provisioning.ensureSubject(`email:${adminEmail}`);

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
    signerPubkey: provisioning.bunkerPubkey,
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

const signer = await startSigner(signerCfg, { store: signerStore, log: (m) => console.log(`[business] signer: ${m}`) });

// ---- web app ----------------------------------------------------------------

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
  HOLONS_TENANT_RELAY: tier,
  VITE_HOLONS_TENANT_RELAY: tier,
  EMAIL_TRANSPORT: process.env.EMAIL_TRANSPORT || 'console',
  AUTH_SESSION_STORE: 'memory',
  AUTH_KEY_CUSTODY: 'signer',
  SIGNER_URL: signer.url,
  SIGNER_API_SECRET: secrets.SIGNER_API_SECRET,
  SIGNER_PUBKEY: signer.service.bunkerPubkey,
};
// Org custody never derives keys on the web server.
delete env.NOSTR_DERIVATION_SECRET;
delete env.HOLONS_ALLOW_PROD_WRITES;

console.log(`[business] web app       http://localhost:${webPort}  (sign in as ${adminEmail}; links print below)`);
const web = spawn('pnpm', ['-F', 'holons-web', 'exec', 'vite', 'dev', '--port', String(webPort), '--strictPort'], {
  cwd: root,
  env,
  stdio: 'inherit',
});

const stop = async (code = 0) => {
  web.kill('SIGTERM');
  await Promise.allSettled([signer.close(), gateway?.close(), upstream.close?.()]);
  process.exit(code);
};
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
web.on('exit', (code) => stop(code ?? 0));
