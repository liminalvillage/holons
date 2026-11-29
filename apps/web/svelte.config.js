import netlifyAdapter from "@sveltejs/adapter-netlify";
import nodeAdapter from "@sveltejs/adapter-node";

// Netlify by default; SVELTE_ADAPTER=node builds a standalone Node server
// (the self-hosted Business edition, e.g. on the relay droplet).
const adapter =
  process.env.SVELTE_ADAPTER === "node" ? nodeAdapter : netlifyAdapter;
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

/** @type {import('@sveltejs/kit').Config} */
const config = {
  kit: {
    adapter: adapter(),
    // The monorepo keeps a single root .env (shared by web + bot). Point
    // SvelteKit's $env loader there so $env/dynamic/private sees server secrets
    // (TELEGRAM, AUTH_JWT_SECRET, NOSTR_DERIVATION_SECRET) in local dev. In
    // production these come from the platform's process.env (Netlify) regardless.
    // SVELTE_ENV_DIR overrides it for builds that must not see the root .env
    // (VITE_ values are baked into the client bundle).
    env: { dir: process.env.SVELTE_ENV_DIR || "../.." },
  },
  build: {
    rollupOptions: {
      external: ["siwe"],
    },
  },
  // Enhanced preprocessing with better TypeScript support
  preprocess: [
    vitePreprocess({
      typescript: {
        // Relax TypeScript checking for Svelte components
        compilerOptions: {
          skipLibCheck: true,
          noImplicitAny: false,
          allowSyntheticDefaultImports: true,
        },
      },
    }),
  ],
};

export default config;
