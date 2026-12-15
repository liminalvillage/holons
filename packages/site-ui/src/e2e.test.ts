// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Two websites, each with its holon and its agent, over one real (local)
// relay: what the people of one holon write shows on both sites, and an
// agreement between the two agents ends in both holons and on both pages.

import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error — the spike relay is plain JS without types
import { startRelay } from '../../holosphere/spike/mini-relay.js';
import { pubkeyOfSecret } from '@holons/core/auth';
import { setFederationPartner } from '@holons/core/federation';
import { createHoloSphere, type HoloSphere } from '@holons/core/holosphere';
import { createNeed } from '@holons/core/needs';
import { createOffer } from '@holons/core/offers';
import { addHolonMember, foundHolon } from '@holons/core/protocol';
import { readHolonSettings } from '@holons/core/settings';
import { readHolonSite, saveSiteSettings } from '@holons/core/site';
import { createTask } from '@holons/core/tasks';
import { holosphereBridgePorts, holosphereNegotiatorPorts } from '@holons/notes-ui/holosphere';
import { createNegotiator } from '@holons/notes-ui/negotiate';
import { freshState } from '@holons/notes-ui/state';
import { createSiteReader } from './reader.js';
import { createSiteService } from './service.js';

const APP = 'site-e2e';
const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(v).slice(0, 600)}`);
    await new Promise((r) => setTimeout(r, 250));
    v = await read();
  }
  return v;
}

async function website(relay: string, holon: string, name: string) {
  const open = async (secret: string): Promise<HoloSphere> => {
    const hs = await createHoloSphere({ appName: APP, relays: [relay], privateKey: secret, store: { adapter: 'memory' }, awaitReady: true });
    closers.push(() => hs.close());
    return hs;
  };
  const people = await open(randomBytes(32).toString('hex'));
  const secret = randomBytes(32).toString('hex');
  const agentKey = pubkeyOfSecret(secret);
  await foundHolon(people, holon, { name });
  await addHolonMember(people, holon, agentKey, 'member');
  await saveSiteSettings(people, holon, { url: `https://${holon}.example`, agent: agentKey }, await readHolonSettings(people, holon));
  const agentHs = await open(secret);
  const agent = createNegotiator({ secret, myHolon: holon, initiator: { id: holon }, state: freshState(), save: async () => {}, ports: holosphereNegotiatorPorts(agentHs, holon, holosphereBridgePorts(agentHs, holon)) });
  closers.push(agent.start());
  const reader = createSiteReader({ relays: [relay], appName: APP });
  closers.push(() => reader.close());
  const service = createSiteService({ read: () => readHolonSite(reader, holon), ttlMs: 0 });
  const json = async () => (await service.handle(new Request('https://x.example/holon.json')))!.json();
  return { holon, people, agent, service, json, put: (item: unknown) => people.put(holon, 'quests', item as never) };
}

describe('website to website', () => {
  it('two sites show each other, agree, and both pages follow', { timeout: 60_000 }, async () => {
    const relay = await startRelay({ maxSubsPerConnection: 20 });
    closers.push(() => relay.close());
    const url = relay.url ?? `ws://127.0.0.1:${relay.port}`;
    const farm = await website(url, 'farm', 'Valle Alta');
    const shop = await website(url, 'shop', 'Officina Bosco');
    const lanes = { inbound: ['quests'], outbound: ['quests'] };
    await setFederationPartner(farm.people, 'farm', 'shop', lanes);
    await setFederationPartner(shop.people, 'shop', 'farm', lanes);

    // Records as any Holons surface writes them: none of them names an agent.
    const by = { id: 'someone' } as never;
    await farm.put({ ...createTask({ holonId: 'farm', initiator: by, title: 'Seed swap', type: 'event' } as never), id: 'swap', when: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) });
    await farm.put(createOffer({ holonId: 'farm', initiator: by, id: 'oil', title: 'Olive oil', category: 'food', supply: { quantity: 30, unit: 'l' }, mode: 'give' }));
    await shop.put(createNeed({ holonId: 'shop', initiator: by, id: 'cook', title: 'Cooking oil', category: 'food', demand: { quantity: 10, unit: 'l' } }));

    const seen = await until(farm.json, (s) => s.opportunities?.length === 1, 'the opportunity on the farm site');
    expect(seen.opportunities[0]).toMatchObject({ direction: 'give', partner: { holon: 'shop', url: 'https://shop.example' }, quantity: 10 });
    const shopSees = await until(shop.json, (s) => s.partners?.[0]?.programme?.length === 1, "the farm's programme on the shop's site");
    expect(shopSees.partners[0]).toMatchObject({ name: 'Valle Alta', programme: [{ title: 'Seed swap' }] });

    // The farm's people ask for a conversation about the shop's need; the shop's agree.
    await until(async () => farm.agent.open('shop', 'cook', { type: 'propose', terms: { quantity: 10, when: 'Saturday' }, offer: 'oil' }).then(() => true, (e) => String(e)), (v) => v === true, 'the conversation to open');
    const [talk] = await until(async () => shop.agent.threads(), (t) => t.length === 1, 'the message to arrive');
    expect(talk).toMatchObject({ turn: 'me', table: { terms: { quantity: 10, unit: 'l', when: 'Saturday' } } });
    await shop.agent.send(talk.thread, { type: 'agree' });
    await until(async () => farm.agent.threads()[0]?.status, (s) => s === 'agreed', 'the agreement to arrive');

    // Settled in the shop's holon, so the need leaves both pages.
    await until(shop.json, (s) => s.needs.length === 0, 'the need to leave the shop site');
    const after = await until(farm.json, (s) => s.opportunities.length === 0, 'the opportunity to leave the farm site');
    expect(after.partners[0].needs).toEqual([]);
    expect(after.unread).toEqual([]);
    // What the farm promised is set aside from its offer, on both sites.
    await until(farm.json, (s) => s.yields[0]?.quantity === 20, 'the farm to show 20 l left');
    await until(shop.json, (s) => s.partners[0]?.yields[0]?.quantity === 20, 'the shop to see 20 l left');
  });
});
