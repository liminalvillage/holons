// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Pre-deploy check for the key-custody unification
// (docs/plans/key-custody-unification.md): with the REAL secret, does the
// custody path give the same keys as the secret-taking functions it replaces?
//
//   pnpm --filter @holons/core build
//   node --env-file=.env scripts/check-custody-parity.mjs [telegramId ...]
//
// Read-only and offline. Prints only true/false — never a key, never the
// secret. Exits 1 on any mismatch.

import { fileURLToPath } from 'node:url';

// Core's built dist, relative to THIS script. derive.js is imported by path on
// purpose: it is the reference the custody path is checked against, and it
// stops being exported from @holons/core/auth once every surface has moved.
const dist = (file) => fileURLToPath(new URL(`../packages/core/dist/auth/${file}`, import.meta.url));
const { custodyFromEnv } = await import(dist('custody.js'));
const { createCustodyKeys } = await import(dist('custody-keys.js'));
const { deriveTelegramNostrKey, deriveIdentityProviderKey, deriveShiftCoordinatorKey } = await import(dist('derive.js'));

const env = process.env;
const kind = (env.KEY_CUSTODY || 'env').trim().toLowerCase();
if (kind !== 'env' && kind !== 'env-secret') {
  console.error(`KEY_CUSTODY=${kind}: this check compares the env-secret custody with the old derivation; nothing to compare.`);
  process.exit(2);
}
const secret = env.NOSTR_DERIVATION_SECRET || '';
if (!secret.trim()) {
  console.error('NOSTR_DERIVATION_SECRET is not set (run with: node --env-file=.env …)');
  process.exit(2);
}

const keys = createCustodyKeys(custodyFromEnv(env));
const same = (a, b) => a.privateKey === b.privateKey && a.publicKey === b.publicKey;
const ids = process.argv.slice(2).length ? process.argv.slice(2) : ['235114395', '1', '-1001234567890'];

const results = [];
// The custody trims the secret. Most call sites it replaces trim it too, but
// the bot's Shifts and memberNames do not: a padded secret would make those
// two disagree with the rest today, and move when they adopt the custody.
results.push(['secret has no surrounding whitespace', secret === secret.trim()]);
for (const id of ids) {
  results.push([`member key, telegram id #${ids.indexOf(id) + 1}`, same(await keys.memberKey(id), deriveTelegramNostrKey(id, secret))]);
}
results.push(['identity-provider key', same(await keys.serviceKey('identity-provider'), deriveIdentityProviderKey(secret))]);
const coordinator = await keys.serviceKey('shift-coordinator');
results.push(['shift-coordinator key', same(coordinator, deriveShiftCoordinatorKey(secret))]);
const pin = (env.SHIFTS_COORDINATOR_PUBKEY || '').trim().toLowerCase();
if (pin) results.push(['shift-coordinator key matches SHIFTS_COORDINATOR_PUBKEY', coordinator.publicKey === pin]);

for (const [label, ok] of results) console.log(`${ok}\t${label}`);
const failed = results.filter(([, ok]) => !ok).length;
console.log(failed ? `FAILED: ${failed} of ${results.length} checks` : `ok: ${results.length} checks`);
process.exit(failed ? 1 : 0);
