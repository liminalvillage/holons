// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The demo's shared pieces: where it runs and how its people write. All of it
// is fictional and local: its own namespace, on a relay that lives in memory.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHoloSphere } from '@holons/core/holosphere';

export const APP = 'holon-sites-demo';
export const RELAY_PORT = 4390;
export const RELAY = `ws://127.0.0.1:${RELAY_PORT}`;
export const DIR = fileURLToPath(new URL('../.demo/', import.meta.url));

export const SITES = {
  farm: { holon: 'valle-alta', name: 'Valle Alta', port: 4301, desk: 4311 },
  shop: { holon: 'officina-bosco', name: 'Officina Bosco', port: 4302, desk: 4312, page: fileURLToPath(new URL('./officina-bosco.html', import.meta.url)) },
};

export const open = (privateKey) => createHoloSphere({ appName: APP, relays: [RELAY], privateKey, store: { adapter: 'memory' }, awaitReady: true });
/** The people steering a site (its ambassador's key). */
export const asPeople = (which) => open(readFileSync(`${DIR}${which}.people.key`, 'utf8').trim());
