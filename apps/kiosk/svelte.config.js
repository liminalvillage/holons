import netlifyAdapter from "@sveltejs/adapter-netlify";
import staticAdapter from "@sveltejs/adapter-static";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

// SVELTE_ADAPTER=static builds the native apps' bundle (`pnpm cap:build`):
// one SPA shell for every route, wrapped by Capacitor (capacitor.config.ts).
// Its /api/* calls go to the deploy named by VITE_API_BASE (lib/native/api).
const native = process.env.SVELTE_ADAPTER === "static";

/** @type {import('@sveltejs/kit').Config} */
const config = {
  // The kiosk pages run entirely client-side (Holosphere lives in the browser),
  // but login needs a server: Telegram OIDC requires a server-side token
  // exchange with the client_secret. adapter-netlify serves the CSR shell and
  // the /api/auth/* endpoints as serverless functions on the same site.
  kit: {
    adapter: native
      ? staticAdapter({
          pages: "build-native",
          assets: "build-native",
          fallback: "index.html",
          strict: false,
        })
      : netlifyAdapter(),
    // A service worker has nothing to cache in an app that ships its files.
    serviceWorker: { register: !native },
    // Single root .env shared across the monorepo, so $env/dynamic/private sees
    // the OIDC secrets in local dev (in prod they come from Netlify's env).
    env: { dir: "../.." },
  },
  preprocess: [vitePreprocess()],
};

export default config;
