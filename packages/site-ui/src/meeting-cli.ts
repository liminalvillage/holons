#!/usr/bin/env node
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// holons-meeting: serve a meeting place (see meeting.ts, docs/holon-sites.md).

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { DEFAULT_RELAYS } from '@holons/core/holosphere';
import { chatLink, meetingName, readHolonSite, sitesAt } from '@holons/core/site';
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
                      everyone's computer. Default: HOLOSPHERE_RELAYS from the environment,
                      else the public community relays (${DEFAULT_RELAYS.join(', ')}),
                      where records are public and stay.
  --app <namespace>   Where records are kept (default HolonsWorkshop, apart from the live Holons).
  --chat <link>       The meeting's own group chat (a Telegram invite link, say), shown
                      on its page and told to every Claude that comes.
  --block <id,id>     Sites not to show here (a site that lost its key, or spam).
  --block-file <file> The same, one id per line, read again on every refresh: edit it
                      to hide a site without a restart.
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
      chat: { type: 'string' },
      block: { type: 'string' },
      'block-file': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) return void process.stdout.write(USAGE);
  const meeting = meetingName(values.meeting) ?? fail('--meeting is required: 3 to 64 lowercase letters, digits and dashes');
  const { relays } = tenantFactoryOptions({ env: process.env, relays: values.relays ?? null });
  if (!relays.length) fail('no relays: pass --relays');
  const log = (line: string) => process.stdout.write(`[holons-meeting] ${line}\n`);
  const url = (values.url ?? `http://${values.host}:${values.port}`).replace(/\/+$/, '');
  const chat = values.chat === undefined ? undefined : (chatLink(values.chat) ?? fail("--chat must be a group's invite link, like https://t.me/+AbCd…, or a public chat address"));
  const ids = (text: string): string[] => text.split(/[\s,]+/).map((x) => x.trim()).filter((x) => x && !x.startsWith('#'));
  const blocked = ids(values.block ?? '');
  const blockFile = values['block-file'];
  if (blockFile) await readFile(blockFile, 'utf8').catch(() => fail(`--block-file ${blockFile} cannot be read`));

  const reader = createSiteReader({ relays, appName: values.app });
  const kitPath = new URL('./kit.mjs', import.meta.url);
  await readFile(kitPath).catch(() => fail('dist/kit.mjs is missing: run the build'));
  const service = createMeetingService({
    info: { meeting, title: values.title ?? meeting, app: values.app, relays, ...(chat ? { chat } : {}) },
    url,
    lang: values.lang,
    sites: () => sitesAt(reader, meeting),
    hidden: async () => [...blocked, ...(blockFile ? ids((await readFile(blockFile, 'utf8').catch(() => '')).replace(/#.*$/gm, '')) : [])],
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
  if (relays.length === DEFAULT_RELAYS.length && relays.every((r) => DEFAULT_RELAYS.includes(r))) log('using the public community relays: what the sites write is public and stays there');
  if (blocked.length || blockFile) log(`not shown here: ${blocked.length} ${blocked.length === 1 ? 'site' : 'sites'}${blockFile ? `, and those in ${blockFile}` : ''}`);
}

main().catch((err) => {
  process.stderr.write(`holons-meeting: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
