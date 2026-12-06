// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

// Thin MCP wrappers around @holons/core/shifts — Elinor community shifts
// (kind-31923 occurrences on the `shifts` lens, kind-31925 signups on
// `shifts_rsvp`, kind-31926 identity attestations on the global
// `shift_identity` lens). The same reads and gates as the Telegram bot's
// /shifts, /myshifts and Take/Drop buttons.
//
// A signup only counts when the member signs it, so take/drop sign with
// `deps.getActorSigner()` — the calling member's own key — and refuse when
// there is none. They never sign with the instance key: an RSVP the holon
// signs for someone is only a request, never a seat.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  createShiftRelayClient,
  decideShiftRsvp,
  findShiftOccurrence,
  formatShiftTime,
  myShiftsRange,
  parseShiftDTag,
  parseShiftRsvp,
  readShiftSchedule,
  recordShiftRsvp,
  shiftDirectory,
  shiftRange,
  shiftRelaysFromEnv,
  shiftRsvpConfirmation,
  shiftsOf,
  summarizeShift,
  type ShiftDirectory,
  type ShiftOccurrence,
  type ShiftRelayClient,
  type ShiftRsvp,
  type ShiftRsvpStatus,
} from '@holons/core/shifts';
import type { ToolDeps } from './index.js';

function ok(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

function fail(message: string, extra?: Record<string, unknown>) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error: message, ...(extra ?? {}) }, null, 2) }],
  };
}

export interface ShiftsToolOptions {
  /** Relay client for publishing signups (tests inject a fake). Default: from env, created on first use. */
  client?: ShiftRelayClient;
  /** Env the defaults read (SHIFTS_RELAYS, SHIFTS_COORDINATOR_PUBKEY, SHIFTS_IDENTITY_BLACKLIST). */
  env?: Record<string, string | undefined>;
}

const NO_SIGNER =
  'Shift signup needs your own key, and this deployment cannot sign as you here. Sign up from the Telegram bot, the kiosk or Elinor instead.';

export function registerShiftsTools(server: McpServer, deps: ToolDeps, options: ShiftsToolOptions = {}): void {
  const env = options.env ?? process.env;
  // The same coordinator pin the chat runtime hands `standardWires.shifts`:
  // the wire already dropped other authors' occurrences, and the directory
  // ranks this coordinator's attestations first.
  const coordinatorPubkey = env.SHIFTS_COORDINATOR_PUBKEY || undefined;
  const blockedProviders = (env.SHIFTS_IDENTITY_BLACKLIST || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  let client = options.client ?? null;
  const relayClient = () => (client ??= createShiftRelayClient({ relays: shiftRelaysFromEnv(env), coordinatorPubkey }));

  const viewer = (): string | null => {
    try {
      return String(deps.resolveActor().id);
    } catch {
      return null;
    }
  };

  async function directoryFor(hs: any, holon: string, attestations: Parameters<typeof shiftDirectory>[0]['attestations']): Promise<ShiftDirectory> {
    let users: unknown = [];
    try {
      users = (await hs.getAll(holon, 'users')) ?? [];
    } catch {
      users = [];
    }
    return shiftDirectory({
      users: Array.isArray(users) ? (users as never) : [],
      attestations,
      coordinatorPubkey,
      blockedProviders,
    });
  }

  const render = (occ: ShiftOccurrence, rsvps: ShiftRsvp[], dir: ShiftDirectory, me: string | null) => {
    const s = summarizeShift(occ, rsvps, dir, me);
    return {
      ...s,
      time: `${formatShiftTime(occ.start, occ.startTzid)}–${formatShiftTime(occ.end, occ.startTzid)}`,
      signedUp: s.capacity !== undefined ? `${s.enrolled.length}/${s.capacity}` : `${s.enrolled.length}`,
    };
  };

  server.registerTool(
    'shift_list',
    {
      description:
        "The holon's community shifts for a period (Elinor format): each with its id (pass it to shift_take/shift_drop), date, time and zone, title, capacity, who is signed up, whether it is full, and whether YOU (the calling member) are on it. range: today | tomorrow | week (default) | YYYY-MM-DD.",
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        range: z.string().optional().describe('today | tomorrow | week (default) | YYYY-MM-DD'),
      },
    },
    async (args) => {
      try {
        const range = shiftRange(args.range);
        if (!range) return fail('Range must be today, tomorrow, week or a date as YYYY-MM-DD.');
        const hs = await deps.getHoloSphere();
        const schedule = await readShiftSchedule(hs, args.holon, range);
        const dir = await directoryFor(hs, args.holon, schedule.attestations);
        const me = viewer();
        return ok({
          holon: args.holon,
          range: args.range?.trim() || 'week',
          ...(range.dateOnly ? { date: range.dateOnly } : {}),
          shifts: schedule.occurrences.map((o) => render(o, schedule.rsvps, dir, me)),
        });
      } catch (err) {
        return fail(`Could not read shifts: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'shift_mine',
    {
      description: "The calling member's own shift signups in this holon for the next two weeks.",
      inputSchema: { holon: z.string().describe('Holon id.') },
    },
    async (args) => {
      try {
        const me = viewer();
        if (!me) return fail('No acting member for this call.');
        const hs = await deps.getHoloSphere();
        const schedule = await readShiftSchedule(hs, args.holon, myShiftsRange());
        const dir = await directoryFor(hs, args.holon, schedule.attestations);
        const mine = shiftsOf(schedule.occurrences, me, schedule.rsvps, dir.identity);
        return ok({ holon: args.holon, shifts: mine.map((o) => render(o, schedule.rsvps, dir, me)) });
      } catch (err) {
        return fail(`Could not read shifts: ${(err as Error).message}`);
      }
    },
  );

  async function rsvp(holon: string, shiftId: string, status: ShiftRsvpStatus) {
    const signer = deps.getActorSigner?.() ?? null;
    if (!signer) return fail(NO_SIGNER, { reason: 'no-signer' });
    let actor;
    try {
      actor = deps.resolveActor();
    } catch {
      return fail('No acting member for this call.');
    }
    // The signer must BE the acting member, or a signup would land on someone else.
    if (String(actor.id).toLowerCase() !== signer.pubkey.toLowerCase()) return fail(NO_SIGNER, { reason: 'no-signer' });
    const parsed = parseShiftDTag(String(shiftId ?? '').trim());
    if (parsed && (parsed.kind !== 'shift' || parsed.groupId !== String(holon))) {
      return fail('Unknown shift.', { reason: 'unknown' });
    }
    const hs = await deps.getHoloSphere();
    // The whole schedule, unwindowed: an id can name a shift outside any list's range.
    const schedule = await readShiftSchedule(hs, holon);
    const occ = findShiftOccurrence(schedule.occurrences, holon, shiftId);
    if (!occ) return fail('That shift is no longer published.', { reason: 'not-published' });
    const dir = await directoryFor(hs, holon, schedule.attestations);
    const decision = decideShiftRsvp(occ, signer.pubkey, status, schedule.rsvps, dir.identity);
    if (!decision.ok) return fail(decision.message, { reason: decision.reason, shift: render(occ, schedule.rsvps, dir, signer.pubkey) });
    const { event, results } = await relayClient().publishRsvp({
      occurrence: occ,
      status,
      previous: decision.previous,
      identity: dir.identity,
      signer,
    });
    if (!results.some((r) => r.status === 'fulfilled')) {
      const reason = results
        .map((r) => (r.status === 'rejected' ? String((r.reason as Error)?.message ?? r.reason) : ''))
        .filter(Boolean)
        .join('; ');
      return fail(`Relay rejected the signup: ${reason || 'unknown error'}`, { reason: 'relay' });
    }
    // The signup lives on the relays, out of sight of the ledger projection:
    // account it as the member's commitment of the shift hours (retracted on a drop).
    const ledger = await recordShiftRsvp(hs, holon, { occurrence: occ, member: actor, status });
    const published = parseShiftRsvp(event);
    const rsvps = published ? [...schedule.rsvps, published] : schedule.rsvps;
    return ok({
      success: true,
      message: shiftRsvpConfirmation(status, occ),
      shift: render(occ, rsvps, dir, signer.pubkey),
      ...(ledger.ok ? {} : { ledgerWarning: ledger.error }),
    });
  }

  server.registerTool(
    'shift_take',
    {
      description:
        "Sign the calling member up for a shift (persists: publishes a kind-31925 signup signed with the member's OWN key, then records the commitment in the ledger). Only for yourself — there is no way to sign up someone else. Refused when the shift is full or you are already on it.",
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        shiftId: z.string().describe("The shift's id from shift_list (shift-<holon>-<date>-<code>, or <date>-<code>)."),
      },
    },
    async (args) => {
      try {
        return await rsvp(args.holon, args.shiftId, 'accepted');
      } catch (err) {
        return fail(`Something went wrong talking to the relay: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'shift_drop',
    {
      description:
        "Take the calling member off a shift (persists: publishes a member-signed kind-31925 cancellation, then retracts the ledger commitment). Only for yourself. Refused when you are not on it.",
      inputSchema: {
        holon: z.string().describe('Holon id.'),
        shiftId: z.string().describe("The shift's id from shift_list (shift-<holon>-<date>-<code>, or <date>-<code>)."),
      },
    },
    async (args) => {
      try {
        return await rsvp(args.holon, args.shiftId, 'declined');
      } catch (err) {
        return fail(`Something went wrong talking to the relay: ${(err as Error).message}`);
      }
    },
  );
}
