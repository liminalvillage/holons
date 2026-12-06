// Thin MCP wrappers around @holons/core/settings — holon settings, flow
// settings, federation link helpers, and value-equation persistence. Web and
// Telegram both import the same primitives from `@holons/core/settings` so
// settings written through this MCP surface land in the same `(holon,
// 'settings', holon)` slot they read back from.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  FlowSettings,
  getDefaultHolonSettings,
  getLensDescription,
  loadSettings,
  parseHolonSettings,
  patchSettings,
  saveSettings,
  type HolonSettings,
  type LensType,
} from '@holons/core/settings';
import {
  removeFederationPartner,
  setFederationPartner,
  type FederationLinkOutcome,
} from '@holons/core/federation';
import { assertEquationEditable } from '@holons/core/governance';
import { unsharedOutbound } from '@holons/core/privacy';
import type { ToolDeps } from './index.js';
import { gate } from './standing.js';

// --- helpers -------------------------------------------------------------

function ok(payload: unknown) {
  return {
    content: [
      { type: 'text' as const, text: JSON.stringify(payload, null, 2) },
    ],
  };
}

function fail(message: string, extra?: Record<string, unknown>) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          { success: false, error: message, ...(extra ?? {}) },
          null,
          2,
        ),
      },
    ],
  };
}

/** Parse a JSON arg, returning null if the result is not an object. */
function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const decoded = JSON.parse(raw);
    if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
      return decoded as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return null;
}

// --- registration --------------------------------------------------------


/** One sentence on what a link edit did to each half. */
function linkNote(o: FederationLinkOutcome): string {
  if (o.self === 'held') return 'Nothing written: this key is not an ambassador of the holon, so its federation record would not count.';
  const own = o.self === 'removed' ? 'This holon no longer links the partner.' : 'This holon\'s half of the link is saved.';
  const partner = {
    linked: 'The partner\'s half was written too (this key is also its ambassador).',
    removed: 'The partner\'s half was removed too (this key is also its ambassador).',
    requested: 'The partner\'s ambassadors were asked to match it; until they accept, their half is unchanged.',
    unchanged: 'The partner\'s half already matches.',
    skipped: '',
  }[o.partner];
  return `${own} ${partner}`.trim();
}

export function registerSettingsTools(server: McpServer, deps: ToolDeps): void {
  // settings_load --------------------------------------------------------
  server.registerTool(
    'settings_load',
    {
      description:
        "Load raw holon settings via @holons/core/settings loadSettings. Returns the persisted object (or null) from (holon, 'settings', holon).",
      inputSchema: {
        holon: z.string().describe('Holon id (e.g. Telegram chat id, Discord channel id).'),
      },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        const settings = await loadSettings(hs, args.holon);
        return ok({ success: true, holon: args.holon, settings });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // settings_save --------------------------------------------------------
  server.registerTool(
    'settings_save',
    {
      description:
        "REPLACES the holon's whole settings document with the one given (no merge): any field you leave out — name, language, timezone, currencies, value equation, hex… — is lost. To change only some fields use settings_patch. Wraps @holons/core/settings saveSettings; persists to (holon, 'settings').",
      inputSchema: {
        holon: z.string(),
        settings: z
          .string()
          .describe('JSON-encoded COMPLETE HolonSettings object; it replaces the stored one.'),
      },
    },
    async (args) => {
      try {
        const parsed = parseJsonObject(args.settings);
        if (!parsed) return fail("'settings' must be a JSON-encoded object.");
        const hs = await deps.getHoloSphere();
        await saveSettings(hs, args.holon, parsed);
        return ok({ success: true, holon: args.holon, settings: parsed });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // settings_patch -------------------------------------------------------
  server.registerTool(
    'settings_patch',
    {
      description:
        "Change some top-level fields of the holon's settings and keep every other field (persisted). Shallow: each key given replaces that key's whole value (e.g. patching `stock` replaces the whole stock object — send it complete); a key set to null is removed. `id` and `_`-prefixed fields cannot be changed. Returns the settings as saved. Wraps @holons/core/settings patchSettings.",
      inputSchema: {
        holon: z.string(),
        patch: z
          .string()
          .describe('JSON-encoded object of top-level settings keys to set (null removes a key), e.g. {"timezone":"Europe/Rome"}.'),
      },
    },
    async (args) => {
      try {
        const parsed = parseJsonObject(args.patch);
        if (!parsed) return fail("'patch' must be a JSON-encoded object.");
        if (Object.keys(parsed).length === 0) return fail("'patch' is empty.");
        const hs = await deps.getHoloSphere();
        const settings = await patchSettings(hs, args.holon, parsed);
        return ok({ success: true, holon: args.holon, changed: Object.keys(parsed), settings });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // flow_settings_get ---------------------------------------------------
  server.registerTool(
    'flow_settings_get',
    {
      description:
        'Construct a FlowSettings instance for the holon and return the normalised HolonSettings (parsed from holosphere, or defaults when nothing is stored).',
      inputSchema: {
        holon: z.string(),
      },
    },
    async (args) => {
      try {
        const hs = await deps.getHoloSphere();
        const flow = new FlowSettings(args.holon);
        const settings: HolonSettings = await flow.loadSettings(hs, args.holon);
        return ok({ success: true, holon: args.holon, settings });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // federation_link_add -------------------------------------------------
  server.registerTool(
    'federation_link_add',
    {
      description:
        'Link (or update) a federation partner on the native federation record — the single federation store, honored by federated reads and publishing — via @holons/core/federation setFederationPartner. Writes THIS holon\'s half; the partner\'s half is written too only when this key is also its ambassador, otherwise the partner\'s ambassadors are sent a federation request (outcome.partner = "requested"; see federation_requests). Linking hands out no key: locked outbound lenses the partner cannot read are listed in `lockedUnshared` — offer privacy_share for them. The `target` JSON must include { targetId }; optional { targetName, inbound, outbound } set the display name and the FULL directional lens arrays (defaults: no lenses flowing yet).',
      inputSchema: {
        holon: z.string(),
        target: z
          .string()
          .describe(
            'JSON-encoded partner seed { targetId: string, targetName?: string, inbound?: string[], outbound?: string[] }.',
          ),
      },
    },
    async (args) => {
      try {
        const parsed = parseJsonObject(args.target) as {
          targetId?: string;
          targetName?: string;
          inbound?: string[];
          outbound?: string[];
        } | null;
        if (!parsed) return fail("'target' must be a JSON-encoded object.");
        const { targetId, targetName, inbound, outbound } = parsed;
        if (typeof targetId !== 'string' || !targetId) {
          return fail("'target.targetId' is required (string).");
        }

        const hs = await deps.getHoloSphere();
        const g = await gate(hs, args.holon, 'federation');
        if (g.refusal) return fail(g.refusal, { standing: g.standing });
        const outcome = await setFederationPartner(hs, args.holon, targetId, {
          inbound: Array.isArray(inbound) ? inbound : [],
          outbound: Array.isArray(outbound) ? outbound : [],
          ...(typeof targetName === 'string' && targetName ? { partnerName: targetName } : {}),
        });
        // A link hands out no key: name the locked lenses the partner gets sealed.
        const locked = await unsharedOutbound(hs, args.holon, targetId, Array.isArray(outbound) ? outbound : []).catch(() => []);
        return ok({
          success: outcome.self !== 'held',
          holon: args.holon,
          targetId,
          outcome,
          note: linkNote(outcome),
          ...(locked.length
            ? { lockedUnshared: locked, privacyNote: `Locked lenses flowing out unshared: ${locked.join(', ')}. The partner reads nothing of them until privacy_share shares each with ${targetId}.` }
            : {}),
        });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // federation_link_remove ----------------------------------------------
  server.registerTool(
    'federation_link_remove',
    {
      description:
        'Unlink a federation partner from the holon’s native federation record via @holons/core/federation removeFederationPartner. Drops this holon\'s half; the partner\'s ambassadors are asked to drop theirs unless this key speaks for the partner too.',
      inputSchema: {
        holon: z.string(),
        target: z.string().describe('Target holon id to unlink.'),
      },
    },
    async (args) => {
      try {
        if (!args.target) return fail("'target' is required.");
        const hs = await deps.getHoloSphere();
        const g = await gate(hs, args.holon, 'federation');
        if (g.refusal) return fail(g.refusal, { standing: g.standing });
        const outcome = await removeFederationPartner(hs, args.holon, args.target);
        return ok({ success: outcome.self !== 'held', holon: args.holon, removedTarget: args.target, outcome, note: linkNote(outcome) });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // equation_save -------------------------------------------------------
  // The settings barrel re-exports `./equation.ts`. That module is currently
  // empty (Unit 1 owns the value-equation logic in core/scoring) so we go via
  // the public settings primitives: load → merge → save. Equation is stored
  // under `settings.valueEquation`, which is exactly what
  // `loadEquation(holosphere, holonId)` reads back from core/scoring.
  server.registerTool(
    'equation_save',
    {
      description:
        "Persist a ScoreEquation for the holon by merging it into the holon's settings under `valueEquation`. Reads the existing settings, layers the new equation in, and writes the whole document back via saveSettings. Refused once a proposal on the equation has passed: from then on only the holon's votes change it.",
      inputSchema: {
        holon: z.string(),
        equation: z
          .string()
          .describe('JSON-encoded ScoreEquation object (see @holons/core/scoring).'),
      },
    },
    async (args) => {
      try {
        const equation = parseJsonObject(args.equation);
        if (!equation) return fail("'equation' must be a JSON-encoded object.");

        const hs = await deps.getHoloSphere();
        const g = await gate(hs, args.holon, 'settings.guarded');
        if (g.refusal) return fail(g.refusal, { standing: g.standing });
        await assertEquationEditable(hs, args.holon);
        const existing = (await loadSettings(hs, args.holon)) ?? {};
        const updated = {
          ...(existing as Record<string, unknown>),
          valueEquation: equation,
        };
        await saveSettings(hs, args.holon, updated);
        return ok({ success: true, holon: args.holon, equation, settings: updated });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // settings_defaults_get ----------------------------------------------
  server.registerTool(
    'settings_defaults_get',
    {
      description:
        'Pure: return the default HolonSettings skeleton for a holon id (no I/O). Wraps @holons/core/settings getDefaultHolonSettings.',
      inputSchema: {
        holon: z.string().describe('Holon id to seed into the defaults.'),
      },
    },
    async (args) => {
      try {
        const settings = getDefaultHolonSettings(args.holon);
        return ok({ success: true, holon: args.holon, settings });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // settings_lens_description_get --------------------------------------
  server.registerTool(
    'settings_lens_description_get',
    {
      description:
        'Pure: return the human-readable description for a lens type. Wraps @holons/core/settings getLensDescription.',
      inputSchema: {
        lensType: z.string().describe('Lens identifier (e.g. "tasks", "expenses", "library").'),
      },
    },
    async (args) => {
      try {
        const description = getLensDescription(args.lensType as LensType);
        return ok({ success: true, lensType: args.lensType, description });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // settings_parse ------------------------------------------------------
  server.registerTool(
    'settings_parse',
    {
      description:
        'Pure: normalise raw holosphere settings data into a populated HolonSettings (defaults for missing fields). Wraps @holons/core/settings parseHolonSettings. Accepts a JSON-encoded object.',
      inputSchema: {
        input: z
          .string()
          .describe('JSON-encoded raw settings object to normalise.'),
      },
    },
    async (args) => {
      try {
        const raw = parseJsonObject(args.input);
        if (!raw) return fail("'input' must be a JSON-encoded object.");
        const settings = parseHolonSettings(raw);
        return ok({ success: true, settings });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  // NOTE: the pure `settings_apply_add_federation_link` /
  // `settings_apply_remove_federation_link` tools were removed — federation
  // links no longer live on the settings lens. Use `federation_link_add` /
  // `federation_link_remove` (native record) instead.
}
