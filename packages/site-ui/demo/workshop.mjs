// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A meeting place to try on this machine only, on a relay in memory with the
// limits of the live ones. Nothing reaches a real relay.
//   pnpm -F @holons/site-ui workshop        then tell a Claude: read http://127.0.0.1:4400

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startRelay } from '../../holosphere/spike/mini-relay.js';

const port = Number(process.env.PORT ?? 4400);
await startRelay({ port: port + 1, maxSubsPerConnection: 20, maxLimit: 500 });
console.log(`[workshop] relay ws://127.0.0.1:${port + 1} is in memory: everything goes when this stops`);
const child = spawn(
  process.execPath,
  [fileURLToPath(new URL('../dist/meeting-cli.js', import.meta.url)), '--meeting', 'trial', '--title', process.env.TITLE ?? 'Trial workshop', '--port', String(port), '--relays', `ws://127.0.0.1:${port + 1}`],
  { stdio: 'inherit' },
);
const stop = () => {
  child.kill();
  process.exit(0);
};
child.on('exit', (code) => process.exit(code ?? 1));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
