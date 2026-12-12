import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { NostrSigner } from '@holons/core/holosphere';
import type { Actor } from '../identity.js';

export interface ToolDeps {
  getHoloSphere: () => Promise<any>;
  resolveActor: (override?: Partial<Actor>) => Actor;
  /** The instance's signing secret (64-hex), for events core signs outside holosphere (NIP-29 state, join requests). */
  getSignerSecret?: () => string | null;
  /**
   * A signer for the member the current call acts for — the key whose pubkey
   * is `resolveActor().id` — for events that only count when the person signs
   * them (shift signups; later member-signed protocol records). Null (or
   * absent) when this deployment cannot sign as that member: the tool must
   * then refuse, never fall back to the instance key. The secret stays inside
   * the signer's closure.
   */
  getActorSigner?: () => NostrSigner | null;
}

const DOMAINS = [
  'holosphere',
  'tasks',
  'expenses',
  'scoring',
  'calendar',
  'users',
  'checklists',
  'library',
  'needs',
  'shopping',
  'federation',
  'commands',
  'settings',
  'roles',
  'announcements',
  'tags',
  'scheduler',
  'inventory',
  'offers',
  'flows',
  'pot',
  'governance',
  'protocol',
  'privacy',
  'holons',
  'search',
  'dna',
  'appreciation',
  'lunation',
  'shifts',
];

/** A domain file that is there but did not load: its tools are missing. */
export interface ToolDomainFailure {
  domain: string;
  error: string;
}

/**
 * True when the import failed because this domain's own file is absent —
 * not when the file is there and something IT imports is missing (the
 * message then names the domain file only as the importer).
 */
export function domainFileMissing(err: unknown, domain: string): boolean {
  const e = err as { code?: string; message?: string };
  const message = String(e?.message ?? '');
  const notFound = e?.code === 'ERR_MODULE_NOT_FOUND' || /Cannot find module|Failed to load url|Failed to resolve import/i.test(message);
  if (!notFound) return false;
  const missing = message.split(/\bimported from\b|\bfrom ['"]/)[0];
  return new RegExp(`[/\\\\]${domain}\\.(js|ts)\\b`).test(missing);
}

/**
 * Register every domain's tools. A domain whose file is not in this worktree
 * is skipped. A file that is there but fails to load (a missing core export
 * after a partial build, a syntax error) is NOT silent: its tools would
 * vanish from every agent without a trace, so the failure is written to
 * stderr and returned for the caller to act on.
 */
export async function registerAllTools(server: McpServer, deps: ToolDeps): Promise<ToolDomainFailure[]> {
  const failures: ToolDomainFailure[] = [];
  for (const domain of DOMAINS) {
    try {
      const mod: any = await import(`./${domain}.js`);
      const registerName = `register${domain[0].toUpperCase()}${domain.slice(1)}Tools`;
      if (typeof mod[registerName] === 'function') {
        mod[registerName](server, deps);
      }
    } catch (err) {
      if (domainFileMissing(err, domain)) continue;
      const error = (err as Error)?.message ?? String(err);
      failures.push({ domain, error });
      console.error(`[holons tools] "${domain}" did not load, its tools are missing: ${error.split('\n')[0]}`);
    }
  }
  failures.push(...(await registerToolExtensions(server, deps)));
  return failures;
}

/**
 * Tool extensions: modules that live outside this repository and add their
 * own tools to every agent surface (the MCP server, and the chat and voice
 * assistants that mount these registrations in process). The deployment names
 * them in `HOLONS_TOOL_EXTENSIONS` — package specifiers or absolute paths,
 * comma-separated. Empty (the default) loads nothing.
 */
export function toolExtensions(raw: string | undefined | null = process.env.HOLONS_TOOL_EXTENSIONS): string[] {
  return [...new Set(String(raw ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
}

/** What an extension module exports. */
export interface ToolExtension {
  registerTools(server: McpServer, deps: ToolDeps): void | Promise<void>;
}

/**
 * Load each named extension and let it register its tools. An extension the
 * deployment asked for and did not get is a failure like a domain that did
 * not load: reported, never silent.
 */
export async function registerToolExtensions(
  server: McpServer,
  deps: ToolDeps,
  specs: readonly string[] = toolExtensions(),
  load: (spec: string) => Promise<unknown> = importExtension,
): Promise<ToolDomainFailure[]> {
  const failures: ToolDomainFailure[] = [];
  for (const spec of specs) {
    try {
      const mod = (await load(spec)) as Partial<ToolExtension> & { default?: Partial<ToolExtension> };
      const register = mod?.registerTools ?? mod?.default?.registerTools;
      if (typeof register !== 'function') throw new Error('the module exports no registerTools(server, deps)');
      await register(server, deps);
    } catch (err) {
      const error = (err as Error)?.message ?? String(err);
      failures.push({ domain: `extension:${spec}`, error });
      console.error(`[holons tools] extension "${spec}" did not load, its tools are missing: ${error.split('\n')[0]}`);
    }
  }
  return failures;
}

async function importExtension(spec: string): Promise<unknown> {
  if (spec.startsWith('/') || /^[A-Za-z]:[\\/]/.test(spec)) {
    const { pathToFileURL } = await import('node:url');
    return import(/* @vite-ignore */ pathToFileURL(spec).href);
  }
  return import(/* @vite-ignore */ spec);
}
