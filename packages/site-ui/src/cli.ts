#!/usr/bin/env node
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// holons-site: serve a public holon as a website and run its agent.
// The public side reads with a throwaway key. With the agent's key it also
// opens the desk, a loopback page where the people steering the site see
// opportunities with partners and answer other sites' agents. Every message
// is written or approved there; nothing is sent on its own.
// See docs/holon-sites.md.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { npubOf, pubkeyOfSecret } from '@holons/core/auth';
import { createHoloSphere } from '@holons/core/holosphere';
import { readHolonSite, siteAgentOf } from '@holons/core/site';
import { tenantFactoryOptions } from '@holons/core/tenant';
import { readHolonSettings } from '@holons/core/settings';
import { holosphereBridgePorts, holosphereNegotiatorPorts } from '@holons/notes-ui/holosphere';
import { createNegotiator } from '@holons/notes-ui/negotiate';
import { startReviewServer } from '@holons/notes-ui/server';
import { loadState, saveState } from '@holons/notes-ui/state';
import { nodeHandler } from './node.js';
import { parseSiteOptions, readAgentKey, SITE_USAGE } from './cli-options.js';
import { createSiteReader } from './reader.js';
import { createSiteService } from './service.js';

function fail(message: string): never {
  process.stderr.write(`holons-site: ${message}\n\n${SITE_USAGE}`);
  process.exit(2);
}

async function main(): Promise<void> {
  const parsed = parseSiteOptions(process.argv.slice(2), process.env);
  if (typeof parsed === 'string') fail(parsed);
  if (parsed.help) return void process.stdout.write(SITE_USAGE);
  const { holon, appName } = parsed;
  const { relays } = tenantFactoryOptions({ env: process.env, relays: parsed.relays?.join(',') ?? null });
  if (!relays.length) fail('no relays: pass --relays');
  // A bad key is said before anything listens.
  const key = await readAgentKey(parsed.keyFile, process.env);
  if ('error' in key) fail(key.error);
  const log = (line: string) => process.stdout.write(`[holons-site] ${line}\n`);

  const reader = createSiteReader({ relays, ...(appName ? { appName } : {}) });
  const service = createSiteService({ read: () => readHolonSite(reader, holon), ttlMs: parsed.ttlMs, log });
  const answer = nodeHandler(service);
  const page = parsed.page;
  const server = createServer((req, res) => {
    if (!page || req.method !== 'GET' || (req.url ?? '/').split('?')[0] !== '/') return void answer(req, res);
    readFile(page).then(
      (html) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }).end(html),
      () => res.writeHead(500).end('The page file could not be read.'),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => reject(err.code === 'EADDRINUSE' ? new Error(`port ${parsed.port} is taken: pass another with --port`) : err));
    server.listen(parsed.port, parsed.host, resolve);
  });
  log(`site: http://${parsed.host}:${parsed.port}/`);
  log(`relays: ${relays.join(', ')} (namespace ${appName ?? 'Holons'})`);
  // One look, so a wrong id or namespace is said now and not as a blank page.
  service.site().then(
    (s) => {
      if (!s.about && !s.programme.length && !s.needs.length && !s.yields.length && !s.genes.length) log(`holon ${holon}: nothing found. Is the id or --app right?`);
    },
    (err) => log(`holon ${holon}: could not be read yet (${err instanceof Error ? err.message : String(err)})`),
  );

  const secret = key.secret;
  if (!secret) {
    log('no agent key: the site is read-only and takes no messages');
    return;
  }
  const me = pubkeyOfSecret(secret);
  const statePath = parsed.state ?? join(homedir(), '.holons-site', holon.replace(/[^\w-]/g, '_'), 'state.json');
  const state = await loadState(statePath);
  const hs = await createHoloSphere({ privateKey: secret, awaitReady: true, store: { adapter: 'file', dir: join(dirname(statePath), 'store') }, relays, ...(appName ? { appName } : {}) });

  if (siteAgentOf(await readHolonSettings(hs, holon)) !== me) log(`the holon does not name this agent yet: an ambassador sets settings.site.agent to ${me}`);
  const negotiator = createNegotiator({
    secret,
    myHolon: holon,
    initiator: { id: holon },
    state,
    save: (s) => saveState(statePath, s),
    ports: holosphereNegotiatorPorts(hs, holon, holosphereBridgePorts(hs, holon, { log })),
    log,
  });
  await startReviewServer({ negotiator, opportunities: async () => (await service.site()).opportunities, port: parsed.deskPort, holonLabel: (await service.site().catch(() => null))?.name ?? holon });
  log(`desk: http://127.0.0.1:${parsed.deskPort}/`);
  log(`agent: ${npubOf(me)}`);
  const stopListening = negotiator.start();
  // An agreement whose record was not readable yet settles on a later pass.
  const timer = setInterval(() => void negotiator.settle().catch((err) => log(`settling failed: ${err instanceof Error ? err.message : String(err)}`)), 30_000);
  const stop = () => {
    clearInterval(timer);
    stopListening();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  process.stderr.write(`holons-site: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
