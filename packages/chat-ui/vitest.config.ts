// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const pkgs = fileURLToPath(new URL('..', import.meta.url));

// Tests run against the workspace sources, so they need no prior build of
// @holons/core or @holons/ai-ui (their package exports point at dist/).
export default defineConfig({
  resolve: {
    alias: [
      // The published JSON contracts are files, not domains.
      {
        find: /^@holons\/core\/schemas\/(.*)$/,
        replacement: `${pkgs}core/schemas/$1`,
      },
      {
        find: /^@holons\/core\/(.*)$/,
        replacement: `${pkgs}core/src/$1/index.ts`,
      },
      { find: /^@holons\/ai-ui$/, replacement: `${pkgs}ai-ui/src/index.ts` },
    ],
  },
  test: {
    include: ['src/**/*.test.ts'],
    testTimeout: 10000,
  },
});
