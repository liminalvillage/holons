// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The bridge's ports over a Holosphere: what is already published, how an
// approved record is published (core's own need and offer publishers, so the
// record lands on the `quests` lens and travels to partners and the map
// exactly as one made on any other surface), and the holon's map cell.

import type { HoloSphere } from '@holons/core/holosphere';
import { readSettingsHex } from '@holons/core/federation';
import { publishNeedNearby, type PublishedNeed } from '@holons/core/needs';
import { holonOf, isOfferRecord, normalizeOffer, publishOfferNearby, remainingSupply } from '@holons/core/offers';
import { directMessageFilter, type NostrEventLike } from '@holons/core/nostr';
import { readHolonSettings } from '@holons/core/settings';
import { siteAgentOf } from '@holons/core/site';
import type { Quest } from '@holons/core/tasks';
import type { BridgePorts } from './bridge.js';
import type { NegotiatorPorts, StandingOffer } from './negotiate.js';

export interface PublishOptions {
  /** Copies to federation partners. Default true. */
  toPartners?: boolean;
  /** A hologram at the holon's map cell (`settings.hex`). Default false. */
  toHex?: boolean;
  log?: (line: string) => void;
}

export function holosphereBridgePorts(hs: HoloSphere, holonId: string, opts: PublishOptions = {}): BridgePorts {
  const toPartners = opts.toPartners !== false;
  const toHex = opts.toHex === true;
  const log = opts.log ?? (() => {});
  return {
    async existingIds() {
      const all = ((await (hs as any).getAll(holonId, 'quests')) ?? []) as Array<{ id?: unknown; _deleted?: boolean }>;
      return new Set(all.filter((r) => r && !r._deleted && typeof r.id === 'string' && r.id.startsWith('note-')).map((r) => String(r.id)));
    },
    async publish(holon, record) {
      const outcome = isOfferRecord(record)
        ? await publishOfferNearby(hs, holon, record, { toPartners, toHex })
        : await publishNeedNearby(hs, holon, record as PublishedNeed, {
            toPartners,
            toHex,
            urgent: (record as PublishedNeed).urgency === 'urgent',
          });
      for (const e of outcome.errors) log(`${record.title}: ${e}`);
      return true;
    },
    hex: () => readSettingsHex(hs, holonId),
  };
}

/**
 * The negotiator's ports: read any holon's need or offer, write to mine as
 * the bridge publishes (so a claimed need or a reserved offer reaches the same
 * partners and map cell), and gift wraps in and out on the relay set — one
 * live REQ for the inbox.
 */
export function holosphereNegotiatorPorts(hs: HoloSphere, holonId: string, bridge: Pick<BridgePorts, 'publish'>): NegotiatorPorts {
  const h = hs as any;
  return {
    async get(holon, id) {
      const r = (await h.get(holon, 'quests', id)) as Quest | null;
      return r && !(r as { _deleted?: boolean })._deleted ? r : null;
    },
    write: (holon, record) => bridge.publish(holon, record),
    publish: (events) => h.publishNostrEvents(events),
    async offers() {
      const out: StandingOffer[] = [];
      for (const r of ((await h.getAll(holonId, 'quests')) ?? []) as unknown[]) {
        const o = normalizeOffer(r);
        if (!o || holonOf(r, holonId) !== holonId || (o.status !== 'open' && o.status !== 'reserved')) continue;
        const left = remainingSupply(o);
        if (left > 0) out.push({ id: String(o.id), title: String(o.title ?? o.id), left, unit: o.supply.unit });
      }
      return out.sort((a, b) => a.title.localeCompare(b.title));
    },
    agentOf: async (holon) => siteAgentOf(await readHolonSettings(hs, holon)),
    listen: (pubkey, sinceSec, onWrap) => h.subscribeNostr(directMessageFilter(pubkey, sinceSec), (e: NostrEventLike) => onWrap(e)),
  };
}
