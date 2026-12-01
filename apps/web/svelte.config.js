import netlifyAdapter from "@sveltejs/adapter-netlify";
import nodeAdapter from "@sveltejs/adapter-node";
import staticAdapter from "@sveltejs/adapter-static";

// Netlify by default; SVELTE_ADAPTER=node builds a standalone Node server
// (the self-hosted Business edition, e.g. on the relay droplet);
// SVELTE_ADAPTER=static builds the native apps' bundle (`pnpm cap:build`):
// one SPA shell for every route, wrapped by Capacitor (capacitor.config.ts),
// whose /api/* calls go to the deploy named by VITE_API_BASE (lib/native/api).
const native = process.env.SVELTE_ADAPTER === "static";
const adapter = native
  ? () =>
      staticAdapter({
        pages: "build-native",
        assets: "build-native",
        fallback: "index.html",
        strict: false,
      })
  : process.env.SVELTE_ADAPTER === "node"
    ? nodeAdapter
    : netlifyAdapter;
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

/** @type {import('@sveltejs/kit').Config} */
const config = {
  kit: {
    adapter: adapter(),
    // A service worker has nothing to cache in an app that ships its files.
    serviceWorker: { register: !native },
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
