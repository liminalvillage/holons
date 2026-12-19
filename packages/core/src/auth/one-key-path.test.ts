// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// One key path: `custodyFromEnv` is the only reader of the master secret, and
// no surface derives a member or service key from the secret itself. Every
// surface asks the custody layer, so KEY_CUSTODY, a KMS and rotation mean the
// same thing everywhere (docs/identity-custody.md, "One key path").
//
// This test reads the source tree. It fails when a new file reads
// NOSTR_DERIVATION_SECRET or calls a secret-taking derivation function; the
// fix is to take a custody (`createCustodyKeys`, `createIdentityContext`),
// not to add the file to the lists below.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** May read the secret from the env. */
const SECRET_READERS = new Set([
  'packages/core/src/auth/custody.ts', // custodyFromEnv — the one reader
  'packages/telegram-ui/src/custody.js', // hands the env to custodyFromEnv; notices when it changes
  'packages/signer/src/main.ts', // one-off import of derived keys into the signer
  'packages/signer/src/config.ts', // SIGNER_LAZY_IMPORT, the same migration
  'scripts/check-custody-parity.mjs', // compares the custody path with the old derivation
  'scripts/dev-business.mjs', // removes the secret from a signer-mode dev env
  'scripts/dev-id.mjs', // the same, for the local Holons ID
]);

/** May call the secret-taking derivation functions. */
const SECRET_DERIVERS = new Set([
  'packages/core/src/auth/derive.ts', // their definitions: reference for the test vectors
  'scripts/check-custody-parity.mjs',
]);

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.svelte-kit', '.netlify', 'tests', 'graphify-out']);
const SOURCE = /\.(ts|js|mjs|svelte)$/;
const TEST_FILE = /\.test\.(ts|js)$/;

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) sources(path, out);
    else if (SOURCE.test(name) && !TEST_FILE.test(name) && !name.includes('bundle')) out.push(path);
  }
  return out;
}

function roots(): string[] {
  const dirs = [join(ROOT, 'scripts')];
  for (const group of ['apps', 'packages']) {
    for (const name of readdirSync(join(ROOT, group))) {
      const src = join(ROOT, group, name, 'src');
      if (statSync(src, { throwIfNoEntry: false })?.isDirectory()) dirs.push(src);
    }
  }
  return dirs;
}

const files = roots().flatMap((dir) => sources(dir));
const offenders = (pattern: RegExp, allowed: Set<string>) =>
  files
    .map((path) => relative(ROOT, path).split('\\').join('/'))
    .filter((rel) => !allowed.has(rel) && pattern.test(readFileSync(join(ROOT, rel), 'utf8')));

describe('one key path', () => {
  it('finds the source tree', () => {
    expect(files.length).toBeGreaterThan(500);
    for (const rel of [...SECRET_READERS, ...SECRET_DERIVERS]) {
      expect(statSync(join(ROOT, rel), { throwIfNoEntry: false })?.isFile(), rel).toBe(true);
    }
  });

  it('only the custody layer reads NOSTR_DERIVATION_SECRET from the env', () => {
    expect(offenders(/\benv\w*\s*(\.|\[\s*['"])NOSTR_DERIVATION_SECRET\b/, SECRET_READERS)).toEqual([]);
  });

  it('no surface derives a key from the secret itself', () => {
    expect(offenders(/\bderive(TelegramNostr|IdentityProvider|ShiftCoordinator)Key\s*\(/, SECRET_DERIVERS)).toEqual([]);
  });
});
