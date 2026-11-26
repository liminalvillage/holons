// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Edition support for the MCP server. The edition is deployment-wide
// (HOLONS_EDITION=org); in the org edition tool descriptions are rewritten
// into the business term pack and tools whose module the feature registry
// hides (on-chain, DNA, library, scoring, hex scales) are disabled.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  featureEnabled,
  resolveEdition,
  type Edition,
  type FeatureId,
} from '@holons/core/edition';
import { localize, packForEdition } from '@holons/core/vocabulary';

/** Tool-name prefix -> the feature that owns it. */
export const TOOL_FEATURE_PREFIXES: ReadonlyArray<readonly [string, FeatureId]> = [
  ['flow_mint', 'onchain'],
  ['flow_claim', 'onchain'],
  ['flow_payout', 'onchain'],
  ['dna_', 'dna'],
  ['chromosome_', 'dna'],
  ['library_', 'library'],
  ['stock_', 'inventory'],
  ['score_', 'scoring'],
  ['needs_list_at_hex', 'hexScales'],
  ['offers_list_at_hex', 'hexScales'],
];

export function toolFeature(name: string): FeatureId | undefined {
  return TOOL_FEATURE_PREFIXES.find(([p]) => name.startsWith(p))?.[1];
}

export function toolEnabled(name: string, edition: Edition): boolean {
  const f = toolFeature(name);
  return !f || featureEnabled(edition, f);
}

export function mcpEdition(env: NodeJS.ProcessEnv = process.env): Edition {
  return resolveEdition({ envDefault: env.HOLONS_EDITION });
}

/**
 * Wrap `server.tool` / `server.registerTool` for the given edition. A no-op
 * for community, so the default surface is byte-for-byte unchanged.
 */
export function applyEdition(server: McpServer, edition: Edition): void {
  if (edition === 'community') return;
  const pack = packForEdition(edition);
  const s = server as any;

  const origTool = s.tool.bind(server);
  s.tool = (...args: any[]) => {
    const name = String(args[0]);
    if (typeof args[1] === 'string') args[1] = localize(args[1], pack);
    const handle = origTool(...args);
    if (!toolEnabled(name, edition)) handle?.disable?.();
    return handle;
  };

  const origRegister = s.registerTool.bind(server);
  s.registerTool = (name: string, config: any, cb: any) => {
    const next =
      config && typeof config.description === 'string'
        ? { ...config, description: localize(config.description, pack) }
        : config;
    const handle = origRegister(name, next, cb);
    if (!toolEnabled(name, edition)) handle?.disable?.();
    return handle;
  };
}
