// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * @fileoverview The kiosk this bot sends people to (KIOSK_ADDRESS): the one
 * place every link to a board or one of its pages takes its host from, and
 * the host of the bot's Mini Apps. Each bot process has its own —
 * @HolonsBot's is https://app.holons.io, @HubsNetwork_bot's
 * https://hubs.network — so a link never leaves the app the person came from.
 *
 * @module utils/kiosk
 */

/** Where links go when the bot's environment names no kiosk. */
export const DEFAULT_KIOSK_ADDRESS = 'https://hubs.network';

/**
 * This bot's kiosk, without a trailing slash.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function kioskAddress(env = process.env) {
  const given = String(env.KIOSK_ADDRESS ?? '').trim();
  return (given || DEFAULT_KIOSK_ADDRESS).replace(/\/+$/, '');
}

/**
 * The kiosk link for a holon: its board, or one of its pages or tabs
 * (`dna?edit`, `apply`, `offers`).
 * @param {string | number} holonId
 * @param {string} [page] path after the holon, already URL-safe
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function kioskUrl(holonId, page = '', env = process.env) {
  const holon = encodeURIComponent(String(holonId ?? '').trim());
  return `${kioskAddress(env)}/${holon}${page ? `/${page}` : ''}`;
}
