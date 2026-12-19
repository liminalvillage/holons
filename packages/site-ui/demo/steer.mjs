// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Steer a demo site from its holon, as its people would from any Holons app:
//   node demo/steer.mjs farm need  "Ladders" tools 2 one
//   node demo/steer.mjs shop offer "Ladders" tools 3 one
//   node demo/steer.mjs farm event "Film night" 2027-01-20T20:30
//   node demo/steer.mjs farm remove oil

import { createNeed } from '@holons/core/needs';
import { createOffer } from '@holons/core/offers';
import { createTask } from '@holons/core/tasks';
import { SITES, asPeople } from './lib.mjs';

const [which, what, title, a, b, c] = process.argv.slice(2);
const site = SITES[which];
if (!site || !title || !['need', 'offer', 'event', 'remove'].includes(what)) {
  console.error('steer.mjs <farm|shop> <need|offer> <title> <category> <quantity> <unit>\nsteer.mjs <farm|shop> event <title> <when>\nsteer.mjs <farm|shop> remove <id>');
  process.exit(2);
}
const hs = await asPeople(which);
const base = { holonId: site.holon, initiator: { id: 'demo' }, title };
if (what === 'remove') await hs.delete(site.holon, 'quests', title);
else {
  const amount = { quantity: Number(b) || 1, unit: c || 'one' };
  const item = what === 'need' ? createNeed({ ...base, category: a, demand: amount }) : what === 'offer' ? createOffer({ ...base, category: a, supply: amount }) : { ...createTask({ ...base, type: 'event' }), id: `event-${Date.now()}`, when: a };
  await hs.put(site.holon, 'quests', item);
  console.log(`${site.name}: ${what} ${item.id}`);
}
await new Promise((r) => setTimeout(r, 800));
process.exit(0);
