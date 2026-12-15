// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// dist/kit.mjs: the kit and all it needs in one file, as a meeting place
// hands it out. It is core itself bundled, so the licence goes with it.

import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

await build({
  stdin: { contents: "import { kitMain } from './dist/kit.js';\nvoid kitMain();\n", resolveDir: import.meta.dirname, sourcefile: 'kit-entry.mjs' },
  outfile: 'dist/kit.mjs',
  bundle: true,
  minify: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  legalComments: 'none',
  banner: {
    js: [
      '// Holons site kit. Copyright Roberto Valenti and the Holons contributors. SPDX-License-Identifier: AGPL-3.0-or-later',
      '// Source: https://github.com/liminalvillage/holons (packages/site-ui)',
      // Some of what is bundled is CommonJS and expects these.
      "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); const __dirname = import.meta.dirname;",
    ].join('\n'),
  },
});

// A bundle can build and still not start: run it once, or the build fails.
execFileSync(process.execPath, ['dist/kit.mjs', '--help'], { cwd: import.meta.dirname, stdio: ['ignore', 'ignore', 'inherit'] });
