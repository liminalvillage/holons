// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The instance a public page is read with: its own throwaway key, enforced
// reads, no hooks, memory only. Never the agent's instance — a seated key
// can open sealed records (core refuses it too).

import { randomBytes } from 'node:crypto';
import { createHoloSphere, type HoloSphere } from '@holons/core/holosphere';

export function createSiteReader(opts: { relays?: string[]; appName?: string } = {}): HoloSphere {
  return createHoloSphere({
    ...(opts.appName ? { appName: opts.appName } : {}),
    ...(opts.relays ? { relays: opts.relays } : {}),
    privateKey: randomBytes(32).toString('hex'),
    store: { adapter: 'memory' },
    enforce: true,
    ledger: false,
    rosterMirror: false,
    registry: false,
  });
}
