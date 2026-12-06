import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  createDefaultProfile,
  getUserProfile,
  getUsers,
  ensureUserProfile,
  saveUserProfile,
  addUserValues,
  addUserNeeds,
  removeUserProfile,
  type TelegramUserLike,
  type UserDB,
  type UserProfile,
} from '@holons/core/users';
import type { ToolDeps } from './index.js';
import { publishProfile } from '@holons/core/identity';
import { signerFromSecretKey } from '@holons/core/holosphere';
import { nameResolver } from './names.js';

const userIdSchema = z.union([z.string(), z.number()]);

function ok(payload: Record<string, unknown>) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ success: true, ...payload }, null, 2),
      },
    ],
  };
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ success: false, error: message }, null, 2),
      },
    ],
    isError: true,
  };
}

function parseJson<T>(label: string, raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new Error(`Invalid JSON for "${label}": ${detail}`);
  }
}

/**
 * Resolve a TelegramUserLike for tools that take `{ userId, user? }`.
 * If `userJson` is provided, parse it; otherwise build a minimal stub from `userId`.
 * `userId` always wins the id field so parsed and stub paths stay consistent.
 */
function resolveTargetUser(userId: string | number, userJson?: string): TelegramUserLike {
  const base = userJson ? parseJson<TelegramUserLike>('user', userJson) : {};
  return { ...base, id: userId };
}

export function registerUsersTools(server: McpServer, deps: ToolDeps): void {
  server.tool(
    'user_create_default_profile',
    'Build a default UserProfile object for the given TelegramUserLike (pure; no I/O).',
    {
      user: z.string().describe('JSON-encoded TelegramUserLike'),
    },
    async ({ user }) => {
      try {
        const u = parseJson<TelegramUserLike>('user', user);
        const profile = createDefaultProfile(u);
        return ok({ profile });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    'user_profile_get',
    'Load a user profile for a holon. Creates a default profile if absent.',
    {
      holon: z.string().describe('Holon id'),
      userId: userIdSchema.describe('Telegram-like user id'),
      user: z
        .string()
        .optional()
        .describe('Optional JSON-encoded TelegramUserLike for richer defaults'),
    },
    async ({ holon, userId, user }) => {
      try {
        const db = (await deps.getHoloSphere()) as UserDB;
        const u = resolveTargetUser(userId, user);
        const profile = await getUserProfile(db, u, holon);
        return ok({ profile });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    'user_profile_ensure',
    'Ensure a user profile exists for a holon (no-op if already present).',
    {
      holon: z.string().describe('Holon id'),
      user: z.string().describe('JSON-encoded TelegramUserLike'),
    },
    async ({ holon, user }) => {
      try {
        const db = (await deps.getHoloSphere()) as UserDB;
        const u = parseJson<TelegramUserLike>('user', user);
        await ensureUserProfile(db, u, holon);
        return ok({ ensured: true, userId: u.id, holon });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    'user_profile_save',
    'Persist an updated user profile against a holon.',
    {
      holon: z.string().describe('Holon id'),
      profile: z.string().describe('JSON-encoded UserProfile'),
    },
    async ({ holon, profile }) => {
      try {
        const db = (await deps.getHoloSphere()) as UserDB;
        const p = parseJson<UserProfile>('profile', profile);
        await saveUserProfile(db, holon, p);
        // This key's own record: publish the kind 0 too, laid over whatever
        // the relays hold, so a name set here shows on any Nostr client and
        // nothing another client set is lost.
        const hs = db as unknown as { currentPubkey?: string };
        const secret = deps.getSignerSecret?.();
        let published = false;
        if (secret && hs.currentPubkey && String(p.id).toLowerCase() === String(hs.currentPubkey).toLowerCase()) {
          const ev = await publishProfile(db as never, signerFromSecretKey(secret), {
            first_name: p.first_name, last_name: p.last_name, username: p.username,
          }, { holon });
          published = !!ev;
          nameResolver(db).invalidate(p.id);
        }
        return ok({ saved: true, holon, userId: p.id, profilePublished: published });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    'user_remove',
    'Remove a member\'s profile from the holon (deletes users/<userId>: their values, needs and role tallies on this holon; Telegram /leave). Without userId, removes the acting member\'s own profile. Removing someone else needs isAdmin (set by the server, not by you) and never removes the holon\'s ambassador. Does not touch their tasks, expenses or keys.',
    {
      holon: z.string().describe('Holon id'),
      userId: userIdSchema.optional().describe('Whose profile to remove; defaults to the acting member.'),
      isAdmin: z.boolean().optional().describe('Whether the caller is a holon admin (overwritten by the chat sandbox).'),
    },
    async ({ holon, userId, isAdmin }) => {
      try {
        const db = (await deps.getHoloSphere()) as UserDB;
        const actorId = deps.resolveActor().id;
        const result = await removeUserProfile(db, holon, userId ?? actorId, { actorId, isAdmin: isAdmin === true });
        if (!result.ok) {
          const why = {
            not_allowed: 'only a group admin can remove someone else\'s profile',
            not_found: 'no such member profile in this holon',
            ambassador: 'the holon\'s ambassador cannot be removed',
          }[result.reason];
          return fail(new Error(why));
        }
        return ok({ removed: result.removed, self: result.self, holon });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    'users_list',
    'List every stored user profile in a holon.',
    {
      holon: z.string().describe('Holon id'),
    },
    async ({ holon }) => {
      try {
        const db = (await deps.getHoloSphere()) as UserDB;
        const users = await getUsers(db, holon);
        return ok({ users });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    'user_values_add',
    'Append (deduplicated) values to a user profile in a holon.',
    {
      holon: z.string().describe('Holon id'),
      userId: userIdSchema.describe('Telegram-like user id'),
      values: z.array(z.string()).describe('Values to append'),
      user: z
        .string()
        .optional()
        .describe('Optional JSON-encoded TelegramUserLike (for first-time profile creation)'),
    },
    async ({ holon, userId, values, user }) => {
      try {
        const db = (await deps.getHoloSphere()) as UserDB;
        const u = resolveTargetUser(userId, user);
        const profile = await addUserValues(db, u, holon, values);
        return ok({ profile });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    'user_needs_add',
    'Append (deduplicated) needs to a user profile in a holon.',
    {
      holon: z.string().describe('Holon id'),
      userId: userIdSchema.describe('Telegram-like user id'),
      needs: z.array(z.string()).describe('Needs to append'),
      user: z
        .string()
        .optional()
        .describe('Optional JSON-encoded TelegramUserLike (for first-time profile creation)'),
    },
    async ({ holon, userId, needs, user }) => {
      try {
        const db = (await deps.getHoloSphere()) as UserDB;
        const u = resolveTargetUser(userId, user);
        const profile = await addUserNeeds(db, u, holon, needs);
        return ok({ profile });
      } catch (e) {
        return fail(e);
      }
    },
  );
}
