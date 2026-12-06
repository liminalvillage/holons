/**
 * Holon membership operations: join / leave.
 *
 * "Join" is implemented as ensuring the user profile exists — there is no
 * separate membership record in the holosphere model. "Leave" deletes the
 * profile from the holon's `users` lens.
 */
import { getUserProfile } from './profile.js';
import type { TelegramUserLike, UserDB, UserProfile } from './types.js';

const USERS_LENS = 'users';

export interface JoinResult {
  /** Loaded (or newly-created) profile, or `null` if join was rejected. */
  profile: UserProfile | null;
  /** True iff the user has a usable username. */
  hasUsername: boolean;
}

/**
 * Add a user to a holon by ensuring their profile exists.
 *
 * Returns the loaded profile and a `hasUsername` flag so callers can decide
 * whether to nudge the user to set one (Telegram-specific concern, but
 * exposed here so the bot doesn't need to re-fetch).
 */
export async function joinHolon(
  db: UserDB,
  user: TelegramUserLike,
  holonId: string | number,
): Promise<JoinResult> {
  const profile = await getUserProfile(db, user, holonId);
  // Original behaviour: only "true" once the profile loaded successfully
  // (so bot users / missing holon are treated as no-username).
  return {
    profile,
    hasUsername: Boolean(profile && user.username),
  };
}

/**
 * Remove a user from a holon by deleting their profile entry.
 * Returns `true` when the underlying delete reported success.
 */
export async function leaveHolon(
  db: UserDB,
  userId: string | number,
  holonId: string | number,
): Promise<boolean> {
  return db.delete(String(holonId), USERS_LENS, String(userId));
}

export type RemoveUserProfileResult =
  | { ok: true; removed: string; self: boolean }
  | { ok: false; reason: 'not_allowed' | 'not_found' | 'ambassador' };

/**
 * Delete a member's profile (`users/<id>`) with the rules the Telegram bot
 * applies: anyone may remove their own (`/leave`); removing someone else is
 * for admins only (Settings → Users), and never the holon's ambassador
 * (`settings.admin`, matched by id, username or @username).
 */
export async function removeUserProfile(
  db: UserDB,
  holonId: string | number,
  target: string | number,
  by: { actorId: string | number; isAdmin?: boolean },
): Promise<RemoveUserProfileResult> {
  const holon = String(holonId);
  const id = String(target).trim();
  const self = id.toLowerCase() === String(by.actorId).trim().toLowerCase();
  if (!self && !by.isAdmin) return { ok: false, reason: 'not_allowed' };
  const profile = (await db.get(holon, USERS_LENS, id)) as UserProfile | null;
  if (!profile) return { ok: false, reason: 'not_found' };
  if (!self) {
    let settings: { admin?: unknown } | null = null;
    try {
      settings = (await db.get(holon, 'settings', holon)) as { admin?: unknown } | null;
    } catch {
      settings = null;
    }
    const admin = settings?.admin != null ? String(settings.admin) : '';
    const username = profile.username ? String(profile.username) : '';
    if (admin && (admin === id || (username && (admin === username || admin === `@${username}`)))) {
      return { ok: false, reason: 'ambassador' };
    }
  }
  await db.delete(holon, USERS_LENS, id);
  return { ok: true, removed: id, self };
}
