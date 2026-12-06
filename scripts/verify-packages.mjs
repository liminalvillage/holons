#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Proves the two published packages — `holosphere` (data layer) and
// `@holons/core` (domain logic) — work OUTSIDE this repository. It packs both
// exactly as a publish would, installs the tarballs into an empty project
// (registry dependencies only, no workspace, strict node_modules), then:
//
//   · imports every entry point of both packages,
//   · round-trips a record through core's HoloSphere factory, offline,
//   · bundles every core domain for the browser, bar the server-only two,
//   · type-checks a consumer file against the shipped declarations,
//   · builds and runs an app that installed `@holons/core` alone.
//
// A source file left out of the tarball, an undeclared dependency or a
// manifest still pointing at `src/` fails here instead of in somebody's
// `npm install @holons/core`.
//
//   pnpm release:check

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOLOSPHERE = join(root, 'packages/holosphere');
const CORE = join(root, 'packages/core');
const manifest = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
// As `prepublishOnly` this runs inside `pnpm publish`, which hands its own
// flags down as npm_config_* variables (dry_run, recursive, tag, …). The packs
// and installs below must not inherit them: under `--dry-run` the nested pack
// would write no tarball at all.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm|pnpm)_config_/i.test(key)));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
const fail = (message) => { throw new Error(message); };

// Core runs in the browser — the kiosk is a static bundle over it — except
// these two, which are server plumbing by design: `ai` holds the Claude API
// key, `ops` guards server-side fetches (node:net, node:dns). Anything else
// that stops bundling for a browser, or starts pulling one of them in, fails.
const SERVER_ONLY = ['ai', 'ops'];

const work = mkdtempSync(join(tmpdir(), 'holons-pack-'));
const keep = process.argv.includes('--keep');

try {
    // The two are released together: core reaches into holosphere's signing,
    // authority and store modules, so one version names a pair that was
    // tested as a pair.
    const hsVersion = manifest(HOLOSPHERE).version;
    const coreVersion = manifest(CORE).version;
    if (hsVersion !== coreVersion) fail(`versions differ: holosphere ${hsVersion}, @holons/core ${coreVersion} — they release in lockstep`);

    // pnpm, not npm: it rewrites `workspace:*` to the real version and applies
    // core's `publishConfig` (exports → dist). Each pack builds first
    // (holosphere `prepare`, core `prepack`).
    console.log(`packing holosphere@${hsVersion} and @holons/core@${coreVersion}…`);
    for (const dir of [HOLOSPHERE, CORE]) run('pnpm', ['pack', '--pack-destination', work], dir);
    const tarballs = readdirSync(work).filter((f) => f.endsWith('.tgz')).map((f) => join(work, f));
    if (tarballs.length !== 2) fail(`expected 2 tarballs, got ${tarballs.length}`);

    const consumer = join(work, 'consumer');
    mkdirSync(consumer);
    // Installed with pnpm's strict layout: a package sees only what it
    // declares, so a dependency core merely borrows from holosphere fails
    // here. The override stands in for the registry copy of holosphere that
    // core's exact pin will resolve to once both are published.
    const tarball = (prefix) => 'file:' + tarballs.find((t) => t.slice(work.length + 1).startsWith(prefix));
    writeFileSync(join(consumer, 'package.json'), JSON.stringify({
        name: 'consumer', private: true, type: 'module',
        dependencies: { holosphere: tarball('holosphere-'), '@holons/core': tarball('holons-core-') },
        pnpm: { overrides: { holosphere: tarball('holosphere-') } },
    }));
    // hoist=false: without it pnpm still lets dependencies reach each other's
    // packages through node_modules/.pnpm/node_modules.
    writeFileSync(join(consumer, '.npmrc'), 'hoist=false\n');
    run('pnpm', ['install', '--silent', '--ignore-workspace'], consumer);

    // What actually got published, read back from the installed copies.
    const installed = (name) => JSON.parse(readFileSync(join(consumer, 'node_modules', name, 'package.json'), 'utf8'));
    const hs = installed('holosphere');
    const core = installed('@holons/core');
    if (core.dependencies.holosphere !== hsVersion) fail(`@holons/core depends on holosphere "${core.dependencies.holosphere}", expected exactly "${hsVersion}"`);
    if (JSON.stringify(core).includes('workspace:')) fail('@holons/core still carries a workspace: specifier');
    if (JSON.stringify(core.exports).includes('./src/')) fail('@holons/core exports point at src/ — it was packed without pnpm (publishConfig not applied)');
    if (existsSync(join(consumer, 'node_modules/@holons/core/src'))) fail('@holons/core ships src/');

    // Every importable entry point of both packages.
    const specifiers = [];
    const presence = [];
    for (const [key, target] of Object.entries(hs.exports)) {
        // The IIFE bundles are for a <script> tag: present, not importable.
        if (/^\.\/(bundle|browser)/.test(key)) presence.push(join('node_modules/holosphere', String(target)));
        else specifiers.push(key === '.' ? 'holosphere' : 'holosphere' + key.slice(1));
    }
    const dist = join(consumer, 'node_modules/@holons/core/dist');
    const domains = readdirSync(dist, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(dist, d.name, 'index.js')))
        .map((d) => d.name);
    if (domains.length < 10) fail(`@holons/core ships only ${domains.length} domains`);
    specifiers.push('@holons/core');
    for (const d of domains) {
        specifiers.push(`@holons/core/${d}`);
        presence.push(join('node_modules/@holons/core/dist', d, 'index.d.ts'));
    }

    writeFileSync(join(consumer, 'probe.mjs'), `
import { existsSync } from 'node:fs';
const failures = [];
for (const file of ${JSON.stringify(presence)}) if (!existsSync(file)) failures.push(file + ' is not in the tarball');
for (const spec of ${JSON.stringify(specifiers)}) {
  try { await import(spec); }
  catch (e) { failures.push(spec + ': ' + String(e && e.message).split('\\n')[0]); }
}
if (!failures.length) {
  // Local-only (no relays): the data layer alone, then through core's factory.
  const { HoloSphere } = await import('holosphere');
  const bare = new HoloSphere({ appName: 'verify-pack' });
  await bare.put('verify-holon', 'notes', { id: 'n1', text: 'hello' });
  if ((await bare.get('verify-holon', 'notes', 'n1'))?.text !== 'hello') failures.push('holosphere: local put/get round trip failed');

  const { createHoloSphere } = await import('@holons/core/holosphere');
  const hs = createHoloSphere({ appName: 'verify-pack', privateKey: '0000000000000000000000000000000000000000000000000000000000000001', env: {} });
  await hs.put('verify-holon', 'quests', { id: 'q1', title: 'hello', type: 'task' });
  if ((await hs.get('verify-holon', 'quests', 'q1'))?.title !== 'hello') failures.push('@holons/core: put/get through createHoloSphere failed');
}
if (failures.length) { console.error(failures.join('\\n')); process.exit(1); }
process.exit(0);
`);
    try { execFileSync(process.execPath, ['probe.mjs'], { cwd: consumer, stdio: ['ignore', 'ignore', 'inherit'] }); }
    catch { fail('the installed packages do not run'); }

    // Every domain but the server-only two, bundled for a browser from the
    // installed copy. Node built-ins have no browser resolution, so a stray
    // `node:fs` is an error here.
    for (const d of SERVER_ONLY) if (!domains.includes(d)) fail(`server-only domain "${d}" no longer exists — update SERVER_ONLY`);
    const browserDomains = domains.filter((d) => !SERVER_ONLY.includes(d));
    const { build } = createRequire(join(HOLOSPHERE, 'package.json'))('esbuild');
    let bundled;
    try {
        bundled = await build({
            entryPoints: Object.fromEntries(browserDomains.map((d) => [d, join(dist, d, 'index.js')])),
            bundle: true, platform: 'browser', format: 'esm', outdir: join(work, 'browser'), write: false, metafile: true, logLevel: 'silent',
        });
    } catch (e) {
        const lines = [...new Set((e.errors ?? []).map((x) => `  ${x.text} ← ${String(x.location?.file ?? '').replace(/^.*\/dist\//, '')}`))];
        fail(`core does not bundle for the browser:\n${lines.join('\n') || e.message}`);
    }
    // Read off the import graph rather than the output: a server-only import
    // that tree-shaking happens to drop today is still a dependency.
    const domainOf = (file) => /@holons\/core\/dist\/([^/]+)\//.exec(file)?.[1];
    const crossings = new Set();
    for (const [file, input] of Object.entries(bundled.metafile.inputs)) {
        const from = domainOf(file);
        if (!from || SERVER_ONLY.includes(from)) continue;   // edges inside ai/ops are their own business
        for (const imp of input.imports) {
            const to = domainOf(imp.path);
            if (SERVER_ONLY.includes(to) || imp.path.includes('@anthropic-ai/')) crossings.add(`${from} → ${to ?? '@anthropic-ai/sdk'}`);
        }
    }
    if (crossings.size) fail(`browser domains import server-only code: ${[...crossings].join(', ')}`);

    // The declarations a TypeScript consumer gets: names resolve, and the
    // factory's return type is a real type rather than a silent `any`.
    writeFileSync(join(consumer, 'check.ts'), `
import type { HoloSphere } from 'holosphere';
import { createHoloSphere } from '@holons/core/holosphere';
import { may } from '@holons/core/holosphere';
type IsAny<T> = 0 extends 1 & T ? true : false;
const typed: IsAny<ReturnType<typeof createHoloSphere>> = false;
const hs: HoloSphere = createHoloSphere({ appName: 'x' });
export { typed, hs, may };
`);
    const tsc = join(root, 'node_modules/.bin/tsc');
    for (const resolution of ['bundler', 'nodenext']) {
        writeFileSync(join(consumer, 'tsconfig.json'), JSON.stringify({
            compilerOptions: { noEmit: true, strict: true, skipLibCheck: true, target: 'es2022', module: resolution === 'nodenext' ? 'nodenext' : 'esnext', moduleResolution: resolution, types: [] },
            files: ['check.ts'],
        }));
        try { execFileSync(tsc, ['-p', '.'], { cwd: consumer, stdio: ['ignore', 'inherit', 'inherit'] }); }
        catch { fail(`the shipped types do not resolve under moduleResolution=${resolution}`); }
    }

    // The documented install — `npm install @holons/core` and nothing else:
    // holosphere arrives as core's dependency, and the app never names it.
    const solo = join(work, 'solo');
    mkdirSync(solo);
    writeFileSync(join(solo, 'package.json'), JSON.stringify({
        name: 'solo', private: true, type: 'module',
        dependencies: { '@holons/core': tarball('holons-core-') },
        pnpm: { overrides: { holosphere: tarball('holosphere-') } },
    }));
    writeFileSync(join(solo, '.npmrc'), 'hoist=false\n');
    run('pnpm', ['install', '--silent', '--ignore-workspace'], solo);
    writeFileSync(join(solo, 'app.ts'), `
import { createHoloSphere, type HoloSphere } from '@holons/core/holosphere';
declare const process: { exit(code: number): never };
const hs: HoloSphere = createHoloSphere({ appName: 'solo', privateKey: '${'0'.repeat(63)}1', env: {} });
await hs.put('solo-holon', 'quests', { id: 'q1', title: 'hello', type: 'task' });
const back = await hs.get('solo-holon', 'quests', 'q1');
if (back?.title !== 'hello') { console.error('round trip failed'); process.exit(1); }
process.exit(0);
`);
    writeFileSync(join(solo, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { strict: true, skipLibCheck: true, target: 'es2022', module: 'nodenext', moduleResolution: 'nodenext', types: [], outDir: 'out' },
        files: ['app.ts'],
    }));
    try {
        execFileSync(tsc, ['-p', '.'], { cwd: solo, stdio: ['ignore', 'inherit', 'inherit'] });
        execFileSync(process.execPath, ['out/app.js'], { cwd: solo, stdio: ['ignore', 'ignore', 'inherit'] });
    } catch { fail('installing @holons/core alone does not give a working, typed app'); }

    console.log(`✅ holosphere@${hsVersion} + @holons/core@${coreVersion}: ${specifiers.length} entry points import, round trips work, types resolve, ${browserDomains.length} core domains bundle for the browser`);
} catch (e) {
    console.error(`❌ not publishable: ${e.message}`);
    process.exitCode = 1;
} finally {
    if (keep) console.log(`kept: ${work}`);
    else rmSync(work, { recursive: true, force: true });
}
