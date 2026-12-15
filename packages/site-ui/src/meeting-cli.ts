#!/usr/bin/env node
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// holons-meeting: serve a meeting place (see meeting.ts, docs/holon-sites.md).

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { meetingName, readHolonSite, sitesAt } from '@holons/core/site';
import { tenantFactoryOptions } from '@holons/core/tenant';
import { createMeetingService } from './meeting.js';
import { nodeHandler } from './node.js';
import { createSiteReader } from './reader.js';

const USAGE = `holons-meeting --meeting <name> [options]

  --meeting <name>    What sites name to be here: lowercase letters, digits, dashes.
  --title <text>      What people read (default: the name).
  --lang <en|it>      The language of its pages (default en).
  --url <address>     The public address, as people type it (default: http://<host>:<port>).
  --port <n>          Default 4400.
  --host <address>    Address to listen on (default 127.0.0.1).
  --relays <url,url>  Relays sites write to and are read from; must be reachable from
                      everyone's computer (default: the deployment's, from the environment).
  --app <namespace>   Where records are kept (default HolonsWorkshop, apart from the live Holons).
`;

function fail(message: string): never {
  process.stderr.write(`holons-meeting: ${message}\n\n${USAGE}`);
  process.exit(2);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      meeting: { type: 'string' },
      title: { type: 'string' },
      lang: { type: 'string' },
      url: { type: 'string' },
      port: { type: 'string', default: '4400' },
      host: { type: 'string', default: '127.0.0.1' },
      relays: { type: 'string' },
      app: { type: 'string', default: 'HolonsWorkshop' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) return void process.stdout.write(USAGE);
  const meeting = meetingName(values.meeting) ?? fail('--meeting is required: 3 to 64 lowercase letters, digits and dashes');
  const { relays } = tenantFactoryOptions({ env: process.env, relays: values.relays ?? null });
  if (!relays.length) fail('no relays: pass --relays');
  const log = (line: string) => process.stdout.write(`[holons-meeting] ${line}\n`);
  const url = (values.url ?? `http://${values.host}:${values.port}`).replace(/\/+$/, '');

  const reader = createSiteReader({ relays, appName: values.app });
  const kitPath = new URL('./kit.mjs', import.meta.url);
  await readFile(kitPath).catch(() => fail('dist/kit.mjs is missing: run the build'));
  const service = createMeetingService({
    info: { meeting, title: values.title ?? meeting, app: values.app, relays },
    url,
    lang: values.lang,
    sites: () => sitesAt(reader, meeting),
    read: (holon) => readHolonSite(reader, holon),
    kit: () => readFile(kitPath, 'utf8'),
    log,
  });
  const server = createServer(nodeHandler(service));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(values.port), values.host, resolve);
  });
  log(`${values.title ?? meeting}: ${url}/`);
  log(`relays: ${relays.join(', ')} (namespace ${values.app})`);
}

main().catch((err) => {
  process.stderr.write(`holons-meeting: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
