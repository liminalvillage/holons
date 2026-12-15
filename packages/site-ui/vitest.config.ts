// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const pkgs = fileURLToPath(new URL('..', import.meta.url));

// Tests run against the workspace sources, so they need no prior build of
// @holons/core (its package exports point at dist/).
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@holons\/core\/(.*)$/, replacement: `${pkgs}core/src/$1/index.ts` },
      { find: /^@holons\/notes-ui\/(.*)$/, replacement: `${pkgs}notes-ui/src/$1.ts` },
    ],
  },
  test: {
    include: ['src/**/*.test.ts'],
    testTimeout: 30000,
  },
});
