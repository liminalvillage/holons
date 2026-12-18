import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vitest/config";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  envDir: resolve(__dirname, "../.."),
  plugins: [sveltekit()],
  resolve: { dedupe: ["svelte"] },
  build: { target: "es2022" },
  server: { fs: { strict: false, allow: [".."] } },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // The ID signer, from its source: the sign-in tests run against it.
    alias: {
      "@holons/signer": resolve(
        __dirname,
        "../../packages/signer/src/index.ts",
      ),
    },
  },
});
