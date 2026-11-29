// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Builds the bot's HoloSphere instance — a thin Node wrapper around the one
 * factory, `@holons/core/holosphere`, configured like the MCP server's (the
 * tools the agent runs expect the same wiring: standard-kind wires,
 * projections, trusted authors, enforced reads), with a persistent key.
 *
 * Private key priority: HOLOSPHERE_NSEC (nsec1… or hex) → stored key → a
 * freshly generated + stored one. The key founds every holon the bot creates
 * for a group (it is their genesis admin): set HOLOSPHERE_NSEC in production
 * and back it up.
 */
import {
  createHoloSphere as coreCreateHoloSphere,
  resolveEnforce,
  resolveRelays,
} from '@holons/core/holosphere';
import { nsecToHex, projectionOptionsFor } from '@holons/core/nostr';
import { membersTrustedAuthors } from '@holons/core/holons';
import { generateSecretKey } from 'nostr-tools';
import { getOrCreateKey } from './utils/keyStorage.js';

function generatePrivateKey(): string {
  return Buffer.from(generateSecretKey()).toString('hex');
}

export interface BotHoloSphere {
  hs: any;
  /** 64-hex signing secret (for events core signs outside holosphere). */
  privateKey: string;
}

export async function createHoloSphere(
  appName: string
): Promise<BotHoloSphere> {
  const privateKey = nsecToHex(
    process.env.HOLOSPHERE_NSEC?.trim() ||
      getOrCreateKey(`${appName}-whatsapp`, generatePrivateKey)
  );
  let hs: any = null;
  hs = await coreCreateHoloSphere({
    appName,
    privateKey,
    relays: resolveRelays(process.env.HOLOSPHERE_RELAYS),
    store: {
      adapter: 'file',
      dir: process.env.HOLOSPHERE_STORE_DIR || './holosphere-store',
    },
    standardWires: {
      shifts: {
        coordinatorPubkey: process.env.SHIFTS_COORDINATOR_PUBKEY || undefined,
      },
      shiftIdentity: {},
    },
    nostr: {
      ...projectionOptionsFor({
        appName,
        privateKey,
        lenses: process.env.HOLOSPHERE_PROJECTIONS,
      }),
      trustedAuthors: (holon: string) =>
        hs ? membersTrustedAuthors(hs)(holon) : Promise.resolve([]),
    },
    enforce: resolveEnforce(process.env.HOLOSPHERE_ENFORCE),
    awaitReady: true,
  });
  return { hs, privateKey };
}

export default createHoloSphere;
