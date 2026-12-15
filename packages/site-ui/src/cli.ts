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
import { parseArgs } from 'node:util';
import { npubOf, pubkeyOfSecret, secretHexOf } from '@holons/core/auth';
import { createHoloSphere } from '@holons/core/holosphere';
import { readHolonSite, siteAgentOf } from '@holons/core/site';
import { readHolonSettings } from '@holons/core/settings';
import { holosphereBridgePorts, holosphereNegotiatorPorts } from '@holons/notes-ui/holosphere';
import { createNegotiator } from '@holons/notes-ui/negotiate';
import { startReviewServer } from '@holons/notes-ui/server';
import { loadState, saveState } from '@holons/notes-ui/state';
import { nodeHandler } from './node.js';
import { createSiteReader } from './reader.js';
import { createSiteService } from './service.js';

const USAGE = `holons-site --holon <id> [options]

  --holon <id>        The public holon the site shows.
  --port <n>          Public port (default 4300).
  --host <address>    Public address to listen on (default 127.0.0.1).
  --relays <url,url>  Relays to use (default: the deployment's, from the environment).
  --page <file>       Your own HTML for / (put <holon-site> elements in it), in place
                      of the built-in page. Read again on every visit.
  --ttl <seconds>     How long one read serves everyone (default 20).

  The agent (optional):
  --key-file <file>   The site agent's nsec (or HOLONS_SITE_KEY). Its key must be
                      linked to the holon, and named in settings.site.agent.
  --desk-port <n>     The desk's port, always on 127.0.0.1 (default 8791).
  --state <file>      Where conversations are kept (default under ~/.holons-site).
`;

function fail(message: string): never {
  process.stderr.write(`holons-site: ${message}\n\n${USAGE}`);
  process.exit(2);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      holon: { type: 'string' },
      port: { type: 'string', default: '4300' },
      host: { type: 'string', default: '127.0.0.1' },
      relays: { type: 'string' },
      page: { type: 'string' },
      ttl: { type: 'string', default: '20' },
      'key-file': { type: 'string' },
      'desk-port': { type: 'string', default: '8791' },
      state: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  const holon = values.holon ?? fail('--holon is required');
  const relays = values.relays?.split(',').map((r) => r.trim()).filter(Boolean);
  const log = (line: string) => process.stdout.write(`[holons-site] ${line}\n`);

  const reader = createSiteReader(relays ? { relays } : {});
  const service = createSiteService({ read: () => readHolonSite(reader, holon), ttlMs: Math.max(1, Number(values.ttl) || 20) * 1000, log });
  const answer = nodeHandler(service);
  const page = values.page;
  const server = createServer((req, res) => {
    if (!page || req.method !== 'GET' || (req.url ?? '/').split('?')[0] !== '/') return void answer(req, res);
    readFile(page).then(
      (html) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }).end(html),
      () => res.writeHead(500).end('The page file could not be read.'),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(values.port), values.host, resolve);
  });
  log(`site: http://${values.host}:${values.port}/`);

  const raw = values['key-file'] ? await readFile(values['key-file'], 'utf8') : process.env.HOLONS_SITE_KEY;
  if (!raw) {
    log('no agent key: the site is read-only and takes no messages');
    return;
  }
  const secret = secretHexOf(raw) ?? fail('the agent key is not an nsec or a hex secret key');
  const me = pubkeyOfSecret(secret);
  const statePath = values.state ?? join(homedir(), '.holons-site', holon.replace(/[^\w-]/g, '_'), 'state.json');
  const state = await loadState(statePath);
  const hs = await createHoloSphere({ privateKey: secret, awaitReady: true, store: { adapter: 'file', dir: join(dirname(statePath), 'store') }, ...(relays ? { relays } : {}) });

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
  await startReviewServer({ negotiator, opportunities: async () => (await service.site()).opportunities, port: Number(values['desk-port']), holonLabel: (await service.site().catch(() => null))?.name ?? holon });
  log(`desk: http://127.0.0.1:${values['desk-port']}/`);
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
