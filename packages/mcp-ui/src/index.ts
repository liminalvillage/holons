#!/usr/bin/env node
import './silence-stdout.js';
// Load .env from the monorepo root (single source of truth shared with web + bot).
// Falls back silently if the file is missing.
import { config as loadDotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');
// A relative HOLOSPHERE_STORE_DIR (file-backed store) resolves against CWD,
// which may be `/` (EROFS) when launched from clients like Claude Desktop.
// Pin CWD to the monorepo root so relative paths and the root .env line up.
// Respect HOLONS_CWD if the operator wants a different writable location.
try {
  process.chdir(process.env.HOLONS_CWD || REPO_ROOT);
} catch (err) {
  console.error('[holons-mcp-ui] failed to chdir to repo root:', err);
}
loadDotenv({ path: resolve(REPO_ROOT, '.env'), quiet: true });
loadDotenv({ quiet: true }); // also pick up cwd .env if present (no-op when absent)
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import http from 'http';
import { createServer } from './server.js';
import { createHttpHandler } from './http.js';
import { oauthFromEnv } from './oauth/config.js';

async function main() {
  const portArg = process.argv.indexOf('--port');
  if (portArg !== -1 && process.argv[portArg + 1]) {
    const port = parseInt(process.argv[portArg + 1], 10);
    const allowedHosts = (process.env.HOLONS_MCP_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
    const oauth = oauthFromEnv();
    const trust = (process.env.HOLONS_MCP_TRUST_PROXY ?? '').trim();
    const trustProxy = !trust ? undefined : trust === 'true' ? true : /^\d+$/.test(trust) ? Number(trust) : trust;
    const httpServer = http.createServer(createHttpHandler(createServer, { allowedHosts, oauth: oauth ?? undefined, trustProxy }));
    // Behind a reverse proxy, HOLONS_MCP_HOST=127.0.0.1 keeps the port off the network.
    const host = (process.env.HOLONS_MCP_HOST ?? '').trim() || undefined;
    httpServer.listen(port, host, () => {
      if (oauth) {
        console.error(`holons-mcp-ui listening on port ${port}: Streamable HTTP at ${new URL('/mcp', oauth.publicUrl).href}, OAuth on; each user signs with their own signer`);
      } else {
        console.error(`holons-mcp-ui listening on port ${port}: Streamable HTTP at /mcp, SSE at /sse`);
        console.error('holons-mcp-ui: no authentication (set HOLONS_MCP_PUBLIC_URL for OAuth); whoever reaches this port acts with this server\'s key');
      }
    });
  } else {
    const transport = new StdioServerTransport();
    await (await createServer()).connect(transport);
    console.error('holons-mcp-ui running on stdio');
  }
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
