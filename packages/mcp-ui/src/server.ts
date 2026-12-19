import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { signerFromSecretKey, type RemoteSigner } from '@holons/core/holosphere';
import { getHoloSphere, getSignerSecret } from './holosphere.js';
import { resolveActor, type Actor } from './identity.js';
import { annotateTools } from './annotations.js';
import { applyEdition, mcpEdition } from './edition.js';
import { registerAllTools, type ToolDeps } from './tools/index.js';

/** Who a session acts as: a user's pubkey, their signer, and the HoloSphere that signs through it. */
export interface SessionIdentity {
  pubkey: string;
  signer: RemoteSigner;
  holosphere: any;
}

/**
 * A server for one session. Without `identity` it acts with this process's
 * key (stdio, or HTTP without OAuth). With one, every tool reads and writes
 * as that user through their signer, and the process key is never offered.
 */
export async function createServer(identity?: SessionIdentity): Promise<McpServer> {
  const server = new McpServer({
    name: 'holons-mcp-ui',
    version: '0.1.0',
    description:
      'MCP server exposing every @holons/core function as an independently-callable tool.',
  });
  // Every tool gets a title and read-only / destructive hints (annotations.ts).
  annotateTools(server);
  applyEdition(server, mcpEdition());
  const deps: ToolDeps = identity ? userDeps(identity) : processDeps();
  await registerAllTools(server, deps);
  return server;
}

function processDeps(): ToolDeps {
  // Built on first use, then reused: the key is read from the environment once.
  let signer: ReturnType<typeof signerFromSecretKey> | null | undefined;
  const processSigner = () => {
    if (signer === undefined) {
      const secret = getSignerSecret();
      signer = secret ? signerFromSecretKey(secret) : null;
    }
    return signer;
  };
  return {
    getHoloSphere,
    resolveActor,
    getSigner: processSigner,
    // This server holds one key: it can sign as the actor only when the actor
    // IS that key (HOLONS_ACTOR_ID set to its pubkey). Anyone else: no signer.
    getActorSigner: () => {
      const s = processSigner();
      return s && String(resolveActor().id).toLowerCase() === s.pubkey ? s : null;
    },
  };
}

/**
 * Tools for a signed-in user. The actor is their pubkey, and everything is
 * signed by their own signer: holosphere writes, and the events tools sign
 * themselves (founding a holon, a kind 0, a shift RSVP). The process key is
 * never offered.
 */
function userDeps(identity: SessionIdentity): ToolDeps {
  return {
    getHoloSphere: async () => identity.holosphere,
    resolveActor: (override?: Partial<Actor>) => ({ ...resolveActor(override), id: identity.pubkey }),
    getSigner: () => identity.signer,
    getActorSigner: () => identity.signer,
  };
}
