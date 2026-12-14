#!/usr/bin/env node
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// holons-notes: the second-brain bridge as a local daemon. Watches a vault,
// proposes the needs and offers its notes declare, publishes the ones
// approved on the review page, and carries the conversations other agents
// start about them (open negotiation format, every reply written or approved
// by the person, agreements settled into their holon).
// See docs/second-brain-bridge.md.

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { npubOf, pubkeyOfSecret, secretHexOf } from '@holons/core/auth';
import { createHoloSphere } from '@holons/core/holosphere';
import { readSettingsHex } from '@holons/core/federation';
import { createMarkdownSource, disclosedHex, type DisclosurePolicy } from '@holons/core/notes';
import { createBridge } from './bridge.js';
import { nodeVaultFs } from './fs.js';
import { holosphereBridgePorts, holosphereNegotiatorPorts } from './holosphere.js';
import { createNegotiator } from './negotiate.js';
import { startReviewServer } from './server.js';
import { defaultStatePath, loadState, saveState } from './state.js';

const USAGE = `holons-notes --vault <folder> --holon <id> [options]

  --vault <folder>         The Markdown/Obsidian vault to read.
  --holon <id>             Your personal holon: where records are written.
  --user <id>              Who you are on the records (default: the holon id).
  --key-file <file>        A file holding your nsec (or set HOLONS_NOTES_KEY).
  --port <n>               Review page port on 127.0.0.1 (default 8790).
  --interval <seconds>     How often to rescan (default 60).
  --to-hex                 Also put records on the map at your holon's hex.
  --no-partners            Do not send copies to federation partners.
  --share-description      Publish the note text as the description.
  --share-tags <a,b|all>   Publish these tags (default: none).
  --max-hex-res <n>        Refuse map publishing finer than this H3 resolution.
  --state <file>           Where the bridge keeps its state (default under ~/.holons-notes).
  --relays <url,url>       Relays to use (default: the deployment's, from the environment).
  --local                  No relays: a local store only, for trying it out.
  --once                   Scan once, print the proposals, and exit.
`;

function fail(message: string): never {
  process.stderr.write(`holons-notes: ${message}\n\n${USAGE}`);
  process.exit(2);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      vault: { type: 'string' },
      holon: { type: 'string' },
      user: { type: 'string' },
      'key-file': { type: 'string' },
      port: { type: 'string', default: '8790' },
      interval: { type: 'string', default: '60' },
      'to-hex': { type: 'boolean', default: false },
      'no-partners': { type: 'boolean', default: false },
      'share-description': { type: 'boolean', default: false },
      'share-tags': { type: 'string' },
      'max-hex-res': { type: 'string' },
      state: { type: 'string' },
      relays: { type: 'string' },
      local: { type: 'boolean', default: false },
      once: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  const vault = values.vault ?? fail('--vault is required');
  const holon = values.holon ?? fail('--holon is required');
  const port = Number(values.port);
  const interval = Math.max(5, Number(values.interval) || 60) * 1000;
  const log = (line: string) => process.stdout.write(`[holons-notes] ${line}\n`);

  const policy: DisclosurePolicy = {
    shareDescription: values['share-description'],
    ...(values['share-tags'] ? { shareTags: values['share-tags'] === 'all' ? true : values['share-tags'].split(',').map((t) => t.trim()).filter(Boolean) } : {}),
    ...(values['max-hex-res'] != null ? { maxHexResolution: Number(values['max-hex-res']) } : {}),
  };

  const statePath = values.state ?? defaultStatePath(vault);
  const state = await loadState(statePath);
  await saveState(statePath, state);

  let privateKey: string | null;
  if (values.local) {
    privateKey = randomBytes(32).toString('hex');
  } else {
    const raw = values['key-file'] ? await readFile(values['key-file'], 'utf8') : process.env.HOLONS_NOTES_KEY;
    privateKey = secretHexOf(raw);
    if (!privateKey) fail('a key is required: --key-file <file with your nsec> or HOLONS_NOTES_KEY (or --local to try it out)');
  }

  const hs = await createHoloSphere({
    privateKey,
    awaitReady: true,
    ...(values.local
      ? { appName: 'holons-notes-local', relays: [], store: { adapter: 'file' as const, dir: join(dirname(statePath), 'store') } }
      : values.relays
        ? { relays: values.relays.split(',').map((r) => r.trim()).filter(Boolean) }
        : {}),
  });

  let toHex = values['to-hex'];
  if (toHex && policy.maxHexResolution != null) {
    const hex = await readSettingsHex(hs, holon);
    if (hex && disclosedHex(hex, policy) !== hex) {
      log(`your holon's map cell is finer than --max-hex-res ${policy.maxHexResolution}: map publishing is off. Set a coarser hex in the holon's settings to turn it on.`);
      toHex = false;
    }
  }
  const ports = holosphereBridgePorts(hs, holon, { toPartners: !values['no-partners'], toHex, log });
  const me = pubkeyOfSecret(privateKey!);
  const initiator = { id: values.user ?? holon };
  const save = (s: typeof state) => saveState(statePath, s);

  const bridge = createBridge({
    source: createMarkdownSource(nodeVaultFs(vault)),
    state,
    save,
    ports,
    // Each record names this agent's key, so other agents know where to write about it.
    record: { holonId: holon, initiator, policy, negotiate: me },
  });
  const negotiator = createNegotiator({
    secret: privateKey!,
    myHolon: holon,
    initiator,
    state,
    save,
    ports: holosphereNegotiatorPorts(hs, ports),
    log,
  });

  const first = await bridge.scan();
  log(`read ${first.notes} note(s), ${bridge.pending().length} proposal(s) waiting`);

  if (values.once) {
    for (const c of bridge.pending()) {
      const r = c.after as { demand?: { quantity: number; unit: string }; supply?: { quantity: number; unit: string } };
      const q = r.demand ?? r.supply;
      process.stdout.write(`  ${c.title}${q ? ` (${q.quantity} ${q.unit})` : ''}${c.warnings.length ? `  — ${c.warnings.join(' ')}` : ''}\n`);
    }
    process.exit(0);
  }

  await startReviewServer({ bridge, negotiator, port, holonLabel: holon });
  log(`review page: http://127.0.0.1:${port}/`);
  if (values.local) log('local mode: no relays, so no conversation reaches another agent');
  else log(`your agent listens as ${npubOf(me)}`);
  const stopListening = negotiator.start();
  const timer = setInterval(() => {
    bridge
      .scan()
      .then((r) => r.proposed && log(`${r.proposed} new proposal(s) from ${r.notes} changed note(s)`))
      .catch((err) => log(`scan failed: ${err instanceof Error ? err.message : String(err)}`));
    // An agreement whose record was not readable yet settles on a later pass.
    negotiator.settle().catch((err) => log(`settling failed: ${err instanceof Error ? err.message : String(err)}`));
  }, interval);
  const stop = () => {
    clearInterval(timer);
    stopListening();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  process.stderr.write(`holons-notes: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
