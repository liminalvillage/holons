// SPDX-License-Identifier: AGPL-3.0-or-later
// Stages the store captures: starts the LOCAL Business stack
// (scripts/dev-business.mjs: in-memory mini-relay + tenant signer + the web
// app, on its own namespace, never the production one), signs in a fictional
// owner through the console email transport, founds two fictional
// organisations and seeds them with demo-data.mjs. Then it stays up (Ctrl-C
// stops the stack) so shots.mjs and rec.mjs can run against it.
//
//   node stage.mjs <workDir>
//
// Writes <workDir>/{stack.log,state.json,org.txt,partner.txt}. The relay is
// in memory: every run starts from nothing, so the captures are reproducible.
// Every browser request outside localhost is aborted.
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium, localContext, nav, inPage, BASE } from "./pw.mjs";
import { dataset } from "./demo-data.mjs";

const W = path.resolve(process.argv[2] || "store-work");
fs.mkdirSync(W, { recursive: true });
const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const OWNER = "alex@northwind.example";
const PORT = new URL(BASE).port;
const CORE = (p) => `/@fs${ROOT}/packages/core/dist/${p}`;

// ---- the stack ---------------------------------------------------------------
const logFile = path.join(W, "stack.log");
const log = fs.createWriteStream(logFile);
const env = {
  ...process.env,
  DEV_TELEGRAM_USER: "", // no dev auto-login: the fictional owner signs in by email
  BUSINESS_RESET: "1",
  BUSINESS_TIER: "shared",
  BUSINESS_WEB_PORT: PORT,
  BUSINESS_RELAY_PORT: process.env.STORE_RELAY_PORT || "7891",
  BUSINESS_SIGNER_PORT: process.env.STORE_SIGNER_PORT || "7892",
  BUSINESS_STATE_DIR: path.join(W, "business-state"),
  BUSINESS_NAMESPACE: "HolonsStoreDemo",
  BUSINESS_ADMIN_EMAIL: OWNER,
};
const stack = spawn("node", ["scripts/dev-business.mjs"], {
  cwd: ROOT,
  env,
  stdio: ["ignore", "pipe", "pipe"],
  detached: false,
});
stack.stdout.pipe(log);
stack.stderr.pipe(log);
const stop = () => {
  try {
    stack.kill("SIGTERM");
  } catch {}
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
const text = () => {
  try {
    return fs.readFileSync(logFile, "utf8");
  } catch {
    return "";
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const up = async () => {
  try {
    return (await fetch(BASE + "/")).ok;
  } catch {
    return false;
  }
};
for (let i = 0; i < 240 && !(await up()); i++) await sleep(500);
if (!(await up())) {
  console.error(text());
  stop();
}
console.log("[stage] stack up on", BASE);

// ---- sign in -----------------------------------------------------------------
const links = () =>
  text().match(new RegExp(`http://localhost:${PORT}/#magic=[\\w.\\-]+`, "g")) ||
  [];
const b = await chromium.launch();
const ctx = await localContext(b, { viewport: { width: 1280, height: 900 } });
const p = await ctx.newPage();
await p.goto(BASE + "/", { waitUntil: "domcontentloaded" });
await p.waitForSelector('input[placeholder*="example"]', { timeout: 60000 });
await p.fill('input[placeholder*="example"]', OWNER);
await p.click("text=Email me a sign-in link");
for (let i = 0; i < 60 && !links().length; i++) await sleep(500);
await p.goto("about:blank");
await p.goto(links().at(-1), { waitUntil: "domcontentloaded" });
await p.click('button:has-text("Sign in")', { timeout: 60000 });
await p.waitForURL(/\/[^/]+\/(dashboard|calendar)/, { timeout: 60000 });
const ME = new URL(p.url()).pathname.split("/")[1];
console.log("[stage] signed in as", OWNER, "→", ME.slice(0, 12) + "…");

// ---- organisations + data ----------------------------------------------------
await nav(p, `/${ME}/admin`, 6000);
const D = dataset(ME);
const ids = await inPage(
  p,
  ME,
  `
  const org = await mod(arg + 'org/index.js');
  const a = await org.createOrganization(hs, { name: 'Northwind Commons' });
  const b = await org.createOrganization(hs, { name: 'Riverside Makers' });
  return [a.id, b.id];`,
  CORE(""),
);
const [ORG, PARTNER] = ids;
fs.writeFileSync(path.join(W, "org.txt"), ORG);
fs.writeFileSync(path.join(W, "partner.txt"), PARTNER);
console.log("[stage] organisations", ORG, PARTNER);
// Each step is idempotent and retried: a dev-server reload mid-step (another
// file saved in the repo) only costs a retry.
async function step(name, body, arg) {
  for (let i = 1; ; i++) {
    try {
      const r = await inPage(p, ORG, body, arg);
      console.log("[stage]", name, JSON.stringify(r));
      return r;
    } catch (e) {
      if (i >= 4) throw e;
      console.log(
        "[stage]",
        name,
        "retry",
        i,
        String(e.message || e).split("\n")[0],
      );
      if (!/\/admin$/.test(new URL(p.url()).pathname))
        await nav(p, `/${ME}/admin`, 4000);
      await p.waitForTimeout(4000);
    }
  }
}
const A = { D, PARTNER, CORE: CORE("") };
await step(
  "records",
  `
  const { D, PARTNER } = arg; const out = {};
  const put = async (holon, lens, rows) => { let ok = 0; for (const r of rows) { try { await hs.put(holon, lens, r); ok++; } catch (e) { out[lens + '_err'] = String(e).slice(0, 160); } } out[holon.slice(-4) + ':' + lens] = ok; };
  await put(ORG, 'users', D.users);
  await put(ORG, 'quests', D.quests.map(({ done, completedAt, ...q }) => q)); await put(ORG, 'roles', D.roles); await put(ORG, 'expenses', D.expenses);
  await put(ORG, 'library', D.library); await put(ORG, 'checklists', [D.shopping, ...D.checklists]);
  await put(PARTNER, 'users', D.users.slice(0, 3));
  await put(PARTNER, 'quests', D.partner.quests); await put(PARTNER, 'library', D.partner.library);
  return out;`,
  A,
);
// The value equation the Status page scores with (euros listed first, so the
// expense views open in EUR).
const EQ = {
  initiated: 1,
  completed: 3,
  sent: 0,
  received: 2,
  collaboration: 1,
  participation: 1,
  coParticipants: 0,
  activity: 0,
  groupSize: 0,
  variance: 0,
  currencies: { eur: 0.05, hour: 1 },
};
await step(
  "equation",
  `const sc = await mod(arg.CORE + 'scoring/index.js'); await sc.saveEquation(hs, ORG, arg.EQ); return 'ok';`,
  { ...A, EQ },
);
// Done tasks are completed the way the dashboard completes them (core plan +
// execute), so completions and appreciation reach the ledger and the scores.
await step(
  "completions",
  `
  const t = await mod(arg.CORE + 'tasks/index.js'); const { getEventStore } = await mod('/src/lib/rea/eventStore.ts');
  const es = getEventStore(hs); let n = 0;
  for (const q of arg.D.quests.filter((q) => q.done)) {
    const cur = await hs.get(ORG, 'quests', q.id);
    if (cur?.status === 'completed') { n++; continue; }
    const { done, completedAt, ...base } = q;
    const r = t.applyTaskCompletion({ ...base, status: 'ongoing' }, arg.ME, { isAmbassador: true });
    if (!r.ok) return 'blocked: ' + r.reason;
    const plan = t.planTaskCompletion(r.task, arg.EQ, { holonId: ORG, now: Date.parse(q.completedAt) });
    await t.executeCompletionPlan(hs, es, ORG, plan, { lens: 'quests' }); n++;
  }
  return n;`,
  { ...A, EQ, ME },
);
await step(
  "teams",
  `
  const org = await mod(arg.CORE + 'org/index.js');
  const have = new Set((await org.readTeams(hs, ORG)).map((t) => t.name));
  const mk = async (name, kind, parent) => have.has(name) ? null : org.createTeam(hs, ORG, { name, kind, parentId: parent?.id ?? null });
  const all = () => org.readTeams(hs, ORG);
  await mk('Operations', 'department'); await mk('Finance', 'department'); await mk('Community', 'circle');
  const t = Object.fromEntries((await all()).map((x) => [x.name, x]));
  await mk('Workshop', 'team', t.Operations); await mk('Kitchen', 'team', t.Operations); await mk('Budget circle', 'circle', t.Finance);
  return (await all()).map((x) => x.name);`,
  A,
);
// Opt-in modules of the Business edition, switched on as an admin would.
await step(
  "modules",
  `const org = await mod(arg.CORE + 'org/index.js');
  return org.setOrgModules(hs, ORG, { library: true, offers: true, scoring: true, leaderboards: true });`,
  A,
);
// Federation is off by default on a shared-tier Business relay (publication
// policy), so the partner is linked only where the policy allows it.
await step(
  "federation",
  `const fed = await mod(arg.CORE + 'federation/index.js');
  try { return await fed.setFederationPartner(hs, ORG, arg.PARTNER, { inbound: ['quests', 'library'], outbound: ['quests', 'library'], partnerName: 'Riverside Makers', holonName: 'Northwind Commons' }); }
  catch (e) { return 'skipped: ' + String(e.message || e).slice(0, 80); }`,
  A,
);
const out = await step(
  "check",
  `return { quests: (await hs.getAll(ORG, 'quests')).length, users: (await hs.getAll(ORG, 'users')).length };`,
  A,
);
console.log("[stage] seeded", JSON.stringify(out));
await ctx.storageState({ path: path.join(W, "state.json") });
await b.close();
console.log(
  "[stage] ready — leave this running; run shots.mjs / rec.mjs, then Ctrl-C.",
);
