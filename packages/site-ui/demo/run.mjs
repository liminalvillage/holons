// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Two websites talking to each other, on this machine only.
//   pnpm -F @holons/site-ui demo
// Then change a holon and watch both sites: see demo/steer.mjs.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startRelay } from '../../holosphere/spike/mini-relay.js';
import { pubkeyOfSecret } from '@holons/core/auth';
import { putGene } from '@holons/core/dna';
import { setFederationPartner } from '@holons/core/federation';
import { createNeed } from '@holons/core/needs';
import { createOffer } from '@holons/core/offers';
import { addHolonMember, foundHolon } from '@holons/core/protocol';
import { patchSettings } from '@holons/core/settings';
import { saveSiteSettings } from '@holons/core/site';
import { createTask } from '@holons/core/tasks';
import { APP, DIR, RELAY, RELAY_PORT, SITES, open } from './lib.mjs';

rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true, mode: 0o700 });
await startRelay({ port: RELAY_PORT, maxSubsPerConnection: 20 });
console.log(`relay: ${RELAY} (in memory)`);

const day = (n, time) => {
  const d = new Date(Date.now() + n * 86_400_000);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return time ? `${date}T${time}` : date;
};

const CONTENT = {
  farm: {
    color: '#1d4f63',
    purpose: 'A mountain farm with twelve beds, an olive press and a kitchen that feeds whoever works with us.',
    practices: { title: 'How we work', cards: [['Open kitchen', 'Lunch is at one. Whoever helped in the morning eats.'], ['Shared tools', 'The press and the van are lent before they are rented.'], ['Winter is for learning', 'From December to March the fields rest and the courses run.']] },
    events: [
      ['solstice', 'Solstice fire', day(6, '17:00'), 'Upper field', 'Bring something to burn and something to share.'],
      ['pruning', 'Olive pruning course', day(31, '09:00'), 'Lower grove', 'Two days with Marta. Boots, gloves, lunch included.', day(32, '16:00')],
      ['seeds', 'Seed swap', day(52), 'Kitchen', 'Label what you bring: name, year, where it grew.'],
      ['bread', 'Bread for forty', day(67, '08:30'), 'Wood oven', 'One oven, forty loaves, one morning.'],
      ['walls', 'Dry-stone wall week', day(86), 'Terraces', 'We rebuild the third terrace.', day(90)],
    ],
    needs: [['benches', 'Benches for the long table', 'furniture', 6, 'one', 'Oak or chestnut, two metres, rough is fine.'], ['flour', 'Bread flour', 'food', 40, 'kg', 'Stone-ground if there is any.'], ['hands', 'Hands for the terrace week', 'building', 30, 'hour']],
    yields: [['oil', 'Olive oil', 'food', 60, 'l', 'This autumn’s, unfiltered.', 'sell', 11], ['beds', 'Guest beds', 'lodging', 8, 'night', 'For people who come to work or teach.', 'give'], ['van', 'Van with a driver', 'transport', 1, 'day', undefined, 'lend']],
  },
  shop: {
    color: '#e3a72f',
    purpose: 'A wood workshop in an old sawmill. We make furniture from storm-felled trees and teach the trade.',
    practices: { title: 'How we work', cards: [['Only fallen wood', 'Nothing is cut for us. We log where each tree fell.'], ['Open bench', 'Thursdays the machines are free for anyone who passed the safety hour.']] },
    events: [['open', 'Open bench and safety hour', day(9, '18:00'), 'The sawmill'], ['stools', 'Make a stool in a weekend', day(38, '09:30'), 'The sawmill', 'No experience needed.', day(39, '17:00')], ['spoons', 'Spoon carving', day(73, '15:00'), 'The sawmill']],
    needs: [['canteen', 'Oil for the canteen', 'food', 15, 'l'], ['stay', 'Somewhere for two teachers to sleep', 'lodging', 4, 'night', 'For the stool weekend.'], ['logs', 'Storm-felled chestnut', 'timber', 3, 'one']],
    yields: [['bench', 'Chestnut benches', 'furniture', 10, 'one', 'Two metres, oiled.', 'sell', 90], ['saw', 'Sawmill time', 'craft', 12, 'hour', undefined, 'lend']],
  },
};

const by = { id: 'demo' };
const people = {};
for (const [which, s] of Object.entries(SITES)) {
  const c = CONTENT[which];
  const keys = { people: randomBytes(32).toString('hex'), agent: randomBytes(32).toString('hex') };
  for (const [k, v] of Object.entries(keys)) writeFileSync(`${DIR}${which}.${k}.key`, v, { mode: 0o600 });
  const hs = (people[which] = await open(keys.people));
  const put = (item) => hs.put(s.holon, 'quests', item);
  await foundHolon(hs, s.holon, { name: s.name });
  await addHolonMember(hs, s.holon, pubkeyOfSecret(keys.agent), 'member');
  await saveSiteSettings(hs, s.holon, { url: `http://127.0.0.1:${s.port}`, agent: pubkeyOfSecret(keys.agent) }, null);
  await patchSettings(hs, s.holon, { color: c.color });
  await putGene(hs, s.holon, { id: 'purpose', kind: 'purpose', title: 'Purpose', blurb: c.purpose, color: c.color, order: 0, ack: 'read', alleles: [], lang: 'en' });
  await putGene(hs, s.holon, { id: 'practices', kind: 'practices', title: c.practices.title, blurb: '', order: 1, ack: 'read', alleles: c.practices.cards.map(([title, body], i) => ({ id: `c${i}`, title, body })), lang: 'en' });
  for (const [id, title, when, location, description, ends] of c.events) await put({ ...createTask({ holonId: s.holon, initiator: by, title, type: 'event' }), id, when, location, ...(description ? { description } : {}), ...(ends ? { ends } : {}) });
  for (const [id, title, category, quantity, unit, description] of c.needs) await put(createNeed({ holonId: s.holon, initiator: by, id, title, category, demand: { quantity, unit }, description }));
  for (const [id, title, category, quantity, unit, description, mode, price] of c.yields) await put(createOffer({ holonId: s.holon, initiator: by, id, title, category, supply: { quantity, unit }, description, mode, ...(price ? { price, currency: 'EUR' } : {}) }));
}
// The link is two halves: each holon's people say what they send and take.
const lanes = { inbound: ['quests'], outbound: ['quests'] };
await setFederationPartner(people.farm, SITES.farm.holon, SITES.shop.holon, { ...lanes, partnerName: SITES.shop.name });
await setFederationPartner(people.shop, SITES.shop.holon, SITES.farm.holon, { ...lanes, partnerName: SITES.farm.name });
await new Promise((r) => setTimeout(r, 1500));
await Promise.all(Object.values(people).map((hs) => hs.close()));

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const children = Object.entries(SITES).map(([which, s]) =>
  spawn(process.execPath, [cli, '--holon', s.holon, '--port', s.port, '--desk-port', s.desk, '--relays', RELAY, '--ttl', '3', '--key-file', `${DIR}${which}.agent.key`, '--state', `${DIR}${which}/state.json`, ...(s.page ? ['--page', s.page] : [])].map(String), {
    stdio: 'inherit',
    env: { ...process.env, HOLONS_APP: APP },
  }),
);
const stop = () => {
  for (const c of children) c.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
