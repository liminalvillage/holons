import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { signerFromSecretKey } from '@holons/core/holosphere';
import { getHoloSphere, getSignerSecret } from './holosphere.js';
import { resolveActor } from './identity.js';
import { annotateTools } from './annotations.js';
import { applyEdition, mcpEdition } from './edition.js';
import { registerAllTools, type ToolDeps } from './tools/index.js';

export async function createServer(): Promise<McpServer> {
  const server = new McpServer({
    name: 'holons-mcp-ui',
    version: '0.1.0',
    description:
      'MCP server exposing every @holons/core function as an independently-callable tool.',
  });
  // Every tool gets a title and read-only / destructive hints (annotations.ts).
  annotateTools(server);
  applyEdition(server, mcpEdition());
  const deps: ToolDeps = {
    getHoloSphere,
    resolveActor,
    getSignerSecret,
    // This server holds one key: it can sign as the actor only when the actor
    // IS that key (HOLONS_ACTOR_ID set to its pubkey). Anyone else: no signer.
    getActorSigner: () => {
      const secret = getSignerSecret();
      if (!secret) return null;
      const signer = signerFromSecretKey(secret);
      return String(resolveActor().id).toLowerCase() === signer.pubkey ? signer : null;
    },
  };
  await registerAllTools(server, deps);
  return server;
}
