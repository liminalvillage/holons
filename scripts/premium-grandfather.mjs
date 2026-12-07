// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Grandfather AI premium for the holons that had the assistant before
// premium existed, or comp listed holons by hand (@holons/core/premium).
//
// Run this BEFORE turning AI_PREMIUM=required on the WhatsApp/Signal bots,
// so no group that talks to the assistant today loses it.
//
// WHAT IT DOES
//   - every holon bound to a WhatsApp or Signal group (`__whatsapp__` /
//     `__signal__` chatBindings), plus any ids in HOLONS=a,b,c
//   - gets a 'grandfather' grant with no end date (HOLONS ids: 'comp'),
//     signed by the billing key derived from NOSTR_DERIVATION_SECRET
//   - idempotent: the grant ref is the holon id, so re-running writes nothing new
//
// SAFETY
//   - DRY RUN BY DEFAULT: it lists what it would grant. WRITE=1 writes.
//   - Needs the deployment's NOSTR_DERIVATION_SECRET (root .env) and its
//     namespace (HOLONS_APP) — the same the bots use, or the grants are
//     signed by a key the bots do not trust.
//
// HOW TO RUN (repo root, after `pnpm -F @holons/core build`)
//   node --env-file=.env scripts/premium-grandfather.mjs              # dry run
//   WRITE=1 node --env-file=.env scripts/premium-grandfather.mjs      # write
//   HOLONS=-1001234,holon_abc WRITE=1 node --env-file=.env scripts/premium-grandfather.mjs
//   PROVIDERS=whatsapp node --env-file=.env scripts/premium-grandfather.mjs

const core = (p) => import(new URL(`../packages/core/dist/${p}/index.js`, import.meta.url).href);
const { custodyFromEnv } = await core('auth');
const { createHoloSphere, resolveRelays } = await core('holosphere');
const { billingAuthorities, billingSigner, grantPremiumDays, readPremiumGrants } = await core('premium');

const WRITE = process.env.WRITE === '1';
const APP = process.env.HOLONS_APP || 'Holons';
const PROVIDERS = (process.env.PROVIDERS || 'whatsapp,signal').split(',').map((s) => s.trim()).filter(Boolean);
const EXTRA = (process.env.HOLONS || '').split(',').map((s) => s.trim()).filter(Boolean);

const custody = custodyFromEnv(process.env);
if (!custody) {
  console.error('No key custody: set NOSTR_DERIVATION_SECRET (run with --env-file=.env).');
  process.exit(1);
}
const signer = await billingSigner(custody);
const authorities = await billingAuthorities(custody, process.env);
const hs = createHoloSphere({
  appName: APP,
  relays: resolveRelays(process.env.HOLOSPHERE_RELAYS),
  store: { adapter: 'memory' },
  ledger: false,
  rosterMirror: false,
});

console.log(`namespace ${APP} · billing key ${signer.pubkey.slice(0, 12)}… · ${WRITE ? 'WRITE' : 'dry run'}`);

const targets = new Map(); // holon → { source, why }
for (const provider of PROVIDERS) {
  const rows = (await hs.getAll(`__${provider}__`, 'chatBindings').catch(() => [])) ?? [];
  for (const b of rows) {
    if (!b || b.provider !== provider || typeof b.holonId !== 'string') continue;
    if (!targets.has(b.holonId)) targets.set(b.holonId, { source: 'grandfather', why: `${provider}: ${b.chatName || b.chatId}` });
  }
}
for (const id of EXTRA) if (!targets.has(id)) targets.set(id, { source: 'comp', why: 'HOLONS' });

if (!targets.size) {
  console.log('Nothing to grant (no bindings found — is HOLONS_APP the bots\' namespace?).');
  process.exit(0);
}

const existing = await readPremiumGrants(hs, authorities);
let granted = 0;
for (const [holon, t] of targets) {
  const has = (existing.get(holon) ?? []).some((g) => g.source === t.source && g.ref === holon);
  const line = `${has ? '=' : '+'} ${holon}  (${t.why})`;
  if (has || !WRITE) {
    console.log(line);
    continue;
  }
  const { duplicate } = await grantPremiumDays(
    hs,
    { holon, source: t.source, ref: holon, days: null, by: 'operator:script', note: t.why },
    { signer, authorities }
  );
  if (!duplicate) granted++;
  console.log(line);
}
console.log(WRITE ? `Granted ${granted}; ${targets.size - granted} already had it.` : `Would grant ${[...targets.keys()].filter((h) => !(existing.get(h) ?? []).some((g) => g.ref === h)).length}. Set WRITE=1 to write.`);
// Let the relay publishes drain before exiting.
await new Promise((r) => setTimeout(r, 3000));
process.exit(0);
