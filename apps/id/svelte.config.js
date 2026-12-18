import adapter from "@sveltejs/adapter-node";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

/** @type {import('@sveltejs/kit').Config} */
const config = {
  kit: {
    // A long-running Node server: sign-in needs secrets, a revocation store
    // on disk and a private line to the signer. Behind a proxy set ORIGIN
    // (and ADDRESS_HEADER / XFF_DEPTH for the rate limits) — see README.
    adapter: adapter(),
    // Single root .env shared across the monorepo.
    env: { dir: "../.." },
    // Form posts are accepted from this origin only: SvelteKit's default,
    // which this app relies on (every state change here is a form action).
  },
  preprocess: [vitePreprocess()],
};

export default config;
