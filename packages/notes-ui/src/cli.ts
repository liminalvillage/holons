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
import { aiConfigured, aiModel, completeJSON, createClaude } from '@holons/core/ai';
import {
  combineSources,
  createHolonSource,
  createMarkdownSource,
  disclosedHex,
  suggestCandidates,
  type Ask,
  type DisclosurePolicy,
  type NoteSource,
} from '@holons/core/notes';
import { createBridge } from './bridge.js';
import { nodeVaultFs } from './fs.js';
import { holosphereBridgePorts, holosphereNegotiatorPorts } from './holosphere.js';
import { createNegotiator } from './negotiate.js';
import { createWriteBack } from './writeback.js';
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
  --ai                     Let a model (Claude, ANTHROPIC_API_KEY) suggest needs and
                           offers from notes marked \`holons: suggest\`. Those notes'
                           text is sent to Anthropic; no other note is.
  --write-back             Write each record's status back into its note.
  --profile-needs          Also read the needs on your holon's profile.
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
      ai: { type: 'boolean', default: false },
      'write-back': { type: 'boolean', default: false },
      'profile-needs': { type: 'boolean', default: false },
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

  if (values.ai && !aiConfigured(process.env)) fail('--ai needs ANTHROPIC_API_KEY in the environment');
  const ask: Ask | null = values.ai
    ? async ({ system, user, schema }) => {
        const { output } = await completeJSON({ client: createClaude(process.env), model: aiModel(process.env), system, user, schema, effort: 'low' });
        return output;
      }
    : null;

  const vaultFs = nodeVaultFs(vault);
  const sources: NoteSource[] = [createMarkdownSource(vaultFs)];
  if (values['profile-needs']) {
    const userId = values.user ?? holon;
    sources.push(
      createHolonSource({
        holonId: holon,
        readNeeds: async () => ((await (hs as any).get(holon, 'users', userId)) as { needs?: unknown[] } | null)?.needs,
      }),
    );
  }

  const bridge = createBridge({
    source: sources.length === 1 ? sources[0] : combineSources(sources),
    state,
    save,
    ports,
    log,
    ...(ask ? { suggest: (note, declared) => suggestCandidates(note, { salt: state.salt, ask, declared }) } : {}),
    // Each record names this agent's key, so other agents know where to write about it.
    record: { holonId: holon, initiator, policy, negotiate: me },
  });
  const negotiatorPorts = holosphereNegotiatorPorts(hs, holon, ports);
  const negotiator = createNegotiator({
    secret: privateKey!,
    myHolon: holon,
    initiator,
    state,
    save,
    ports: negotiatorPorts,
    log,
  });
  const writeBack = values['write-back'] ? createWriteBack({ fs: vaultFs, state, save, read: (id) => negotiatorPorts.get(holon, id), log }) : null;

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
    negotiator
      .settle()
      .then(() => writeBack?.())
      .catch((err) => log(`settling or write-back failed: ${err instanceof Error ? err.message : String(err)}`));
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
