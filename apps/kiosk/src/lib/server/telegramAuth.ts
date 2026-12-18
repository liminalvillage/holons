// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server-side sign-in for the kiosk.
//
// The rules are shared with the web dashboard and wequest
// (@holons/auth-server): the Telegram OIDC round trip, the session token
// (lifetimes from the deployment's auth policy, revocation), and where keys
// come from (the deployment's key custody — KEY_CUSTODY, a KMS, rotation).
// This file is what is the kiosk's own:
//
//   - its session realm and cookie, shared across every hub subdomain,
//   - the multi-tenant return trip: all subdomains route through one
//     canonical callback origin (TELEGRAM_OIDC_CALLBACK_ORIGIN) so only ONE
//     redirect_uri is registered in BotFather, then the user is bounced back
//     to the subdomain they came from,
//   - Telegram Mini App launches (initData).
//
//   /login    → redirect to Telegram (Authorization Code + PKCE)
//   /callback → exchange the code, verify the id_token, set the session cookie
//   /session  → the verified profile and its signing key (or a dev user)
//
// Lives under $lib/server, so SvelteKit never bundles it into the client.

import { env } from "$env/dynamic/private";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Cookies } from "@sveltejs/kit";
import {
  buildAuthContext,
  mintSession,
  readSession,
  sessionCookieOptions,
  type AuthContext,
  type SessionIdentity,
  type SessionRealm,
  type TelegramProfile,
  type VerifiedSession,
} from "@holons/auth-server";
import type { CustodyClients, EnvLike, SessionClaims } from "@holons/core/auth";
import {
  createIdentityContext,
  type IdentityContext,
} from "@holons/core/holosphere";

export { transientCookieOptions } from "@holons/auth-server";
export type { TelegramProfile };

export const SESSION_COOKIE = "kiosk_session";

/** JWT issuer + audience: what makes a session the kiosk's and nobody else's. */
const SESSION_REALM: SessionRealm = {
  issuer: "holons-kiosk",
  audience: "holons-kiosk",
};

// --- The kiosk's auth context ---

/** What the kiosk's routes ask for: the shared context plus its signers. */
export interface KioskAuth extends AuthContext {
  /**
   * Signers for members and the shift coordinator, from the deployment's
   * custody. Every lookup is null when there is no custody.
   */
  identity: IdentityContext;
}

/**
 * Pure builder (tests pass their own env). The kiosk is the community
 * edition whatever HOLONS_EDITION says — in dev it shares one root `.env`
 * with the Business dashboard. It signs as members on the server, which the
 * NIP-46 signer cannot do, so KEY_CUSTODY=signer is refused here.
 */
export function buildKioskAuth(
  raw: EnvLike,
  clients: CustodyClients = {},
): KioskAuth {
  const ctx = buildAuthContext(raw, {
    realm: SESSION_REALM,
    edition: "community",
    signerCustody: false,
    clients,
  });
  return { ...ctx, identity: createIdentityContext({ custody: ctx.custody }) };
}

let cached: KioskAuth | null = null;

/**
 * KMS SDK clients for KEY_CUSTODY=aws-kms|gcp-kms. None ship by default (no
 * cloud SDK dependency); a deployment registers its client at startup — see
 * docs/identity-custody.md.
 */
const kmsClients: CustodyClients = {};
export function registerKmsClients(clients: CustodyClients): void {
  Object.assign(kmsClients, clients);
  cached = null; // custody depends on the clients: rebuild on next use
}

/** The kiosk's auth context, built once per process. */
export function authContext(): KioskAuth {
  if (cached) return cached;
  cached = buildKioskAuth(env as EnvLike, kmsClients);
  for (const w of cached.warnings) console.error(`[kiosk auth] ${w}`);
  return cached;
}

/**
 * Why this server cannot sign as members or as the coordinator: the custody
 * error (a KMS without a client, KEY_CUSTODY=signer) or, by default, that no
 * custody is configured at all.
 */
export function custodyProblem(ctx: AuthContext = authContext()): string {
  return (
    ctx.custodyError ??
    "Key custody is not configured (NOSTR_DERIVATION_SECRET, or KEY_CUSTODY with a KMS)"
  );
}

// --- Sessions ---

/** The key-based sign-ins the kiosk offers (the web app also has passkey). */
export type KeyProvider = "nostr" | "ethereum";

/** A chat-app sign-in (WhatsApp, Signal: /api/auth/chat). */
export type ChatIdentity = Extract<SessionIdentity, { kind: "custodial" }> & {
  provider: "whatsapp" | "signal";
};

/**
 * Who a kiosk session belongs to: a Telegram profile, a bare Nostr key, or a
 * chat-app account (its key derived here on every load, like Telegram's).
 */
export type KioskIdentity =
  | Extract<SessionIdentity, { kind: "telegram" | "key" }>
  | ChatIdentity;

function isKioskIdentity(i: SessionIdentity): i is KioskIdentity {
  return (
    i.kind !== "custodial" ||
    i.provider === "whatsapp" ||
    i.provider === "signal"
  );
}

/** A live kiosk session (signature, lifetime and revocation checked), or null. */
export async function readKioskSession(
  token: string | undefined | null,
  ctx: AuthContext = authContext(),
): Promise<{ identity: KioskIdentity; claims: SessionClaims } | null> {
  const session: VerifiedSession | null = await readSession(token, ctx.session);
  if (!session || !isKioskIdentity(session.identity)) return null;
  return { identity: session.identity, claims: session.claims };
}

/** Whoever a session cookie belongs to, or null. */
export async function verifySessionIdentity(
  token: string | undefined | null,
  ctx: AuthContext = authContext(),
): Promise<KioskIdentity | null> {
  return (await readKioskSession(token, ctx))?.identity ?? null;
}

/**
 * The trusted Telegram profile of a session, or null. Key-based sessions
 * yield null here — use {@link verifySessionIdentity} when any signed-in
 * identity will do.
 */
export async function verifySession(
  token: string | undefined | null,
  ctx: AuthContext = authContext(),
): Promise<TelegramProfile | null> {
  const identity = await verifySessionIdentity(token, ctx);
  return identity?.kind === "telegram" ? identity.profile : null;
}

/**
 * Start (or renew) a session: mint the token and set the cookie, shared
 * across hub subdomains. Renewing passes the previous claims, so a deployment
 * with an absolute session lifetime keeps counting from the first sign-in.
 */
export async function setSessionCookie(
  cookies: Cookies,
  url: URL,
  identity: KioskIdentity,
  previous?: SessionClaims,
  ctx: AuthContext = authContext(),
): Promise<{ token: string; expiresAt: number }> {
  const { token, expiresAt } = await mintSession(
    identity,
    ctx.session,
    previous,
  );
  cookies.set(
    SESSION_COOKIE,
    token,
    sessionCookieOptions(url.protocol === "https:", expiresAt, {
      domain: cookieDomain(url.hostname),
    }),
  );
  return { token, expiresAt };
}

/**
 * The URL scheme of the native app (Capacitor appId): a redirect login that
 * a native app started returns there with a sealed handoff
 * (@holons/auth-server native.ts), never to a scheme from the request.
 */
export const NATIVE_SCHEME = "it.rigenerativa.hubsnetwork";

/**
 * The key a Telegram login signs with: the member key the deployment's
 * custody gives that Telegram id — the same key the bot links to every hub
 * the person's chat is in, and the web hands out on login. Delivered to the
 * browser over HTTPS, held in memory there, asked for again from the session
 * cookie on every load. Null without a custody: then the login is a profile
 * only, and the kiosk writes with its device key.
 */
export async function memberKeyFor(
  profile: Pick<TelegramProfile, "id">,
  ctx: AuthContext = authContext(),
): Promise<{ nostrPublicKey: string; nostrPrivateKey: string } | null> {
  if (!ctx.keys) return null;
  try {
    const { publicKey, privateKey } = await ctx.keys.memberKey(profile.id);
    return { nostrPublicKey: publicKey, nostrPrivateKey: privateKey };
  } catch (err) {
    // The custody could not be reached (a KMS outage). The login still
    // works as a profile; say why there is no key rather than hide it.
    console.error("[kiosk auth] member key unavailable:", err);
    return null;
  }
}

/**
 * The key a chat-app sign-in signs with: the member key the WhatsApp or
 * Signal bot uses for that account in its groups (same custody, same
 * derivation). Null without a custody.
 */
export async function chatKeyFor(
  identity: ChatIdentity,
  ctx: AuthContext = authContext(),
): Promise<{ nostrPublicKey: string; nostrPrivateKey: string } | null> {
  if (!ctx.custody) return null;
  try {
    const { publicKey, privateKey } = await ctx.custody.deriveKey({
      provider: identity.provider,
      subject: identity.subject,
    });
    return { nostrPublicKey: publicKey, nostrPrivateKey: privateKey };
  } catch (err) {
    console.error("[kiosk auth] chat key unavailable:", err);
    return null;
  }
}

// --- Where a login returns to ---

/**
 * Whether `origin` is a safe place to redirect the user back to after login
 * (prevents the return cookie from being used as an open redirect): the
 * callback's own origin (`self` — a deploy on any domain, e.g. app.holons.io,
 * running its own callback), any hubs.network host over https, or localhost
 * in dev.
 */
export function isAllowedReturnOrigin(
  origin: string | undefined | null,
  self?: string,
): boolean {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (self && u.origin === new URL(self).origin) return true;
    const h = u.hostname;
    const isHub = h === "hubs.network" || h.endsWith(".hubs.network");
    const isLocal = h === "localhost" || h === "127.0.0.1";
    return (u.protocol === "https:" && isHub) || isLocal;
  } catch {
    return false;
  }
}

/**
 * Where the callback sends the user after login: the full URL the login
 * endpoint remembered (origin + path + query, so a deep link into a card
 * survives the round-trip) when its origin is allowed, else this host's root.
 * A bare origin normalises to `origin/`.
 */
export function returnDestination(
  returnTo: string | undefined | null,
  self?: string,
): string {
  if (!isAllowedReturnOrigin(returnTo, self)) return "/";
  try {
    return new URL(returnTo as string).href;
  } catch {
    return "/";
  }
}

/**
 * Cookie domain for the request host: `.hubs.network` for any hub subdomain so
 * the session is shared across tenants; undefined for localhost/previews.
 */
export function cookieDomain(hostname: string): string | undefined {
  return hostname === "hubs.network" || hostname.endsWith(".hubs.network")
    ? ".hubs.network"
    : undefined;
}

// --- Telegram Mini App launch (initData) ---
//
// A Mini App (`t.me/<bot>/tasks?startapp=<holon>`) opens the kiosk inside
// Telegram with `initData`: the launching user and the start param, signed by
// the bot that opened it (HMAC-SHA256 keyed by HMAC("WebAppData", bot token),
// per Telegram's docs). Verifying it is a login with no round-trip.

/** How old a launch may be before it no longer logs anyone in. */
export const INIT_DATA_MAX_AGE_S = 24 * 60 * 60;

export interface MiniAppLaunch {
  profile: TelegramProfile;
  startParam: string | null;
}

/**
 * Verify a Mini App's `initData` against each bot that may have opened it
 * (the dev and prod bots share a deploy) and return who launched it, or null
 * when no bot signed it, it is stale, or it names no user.
 */
export function verifyInitData(
  initData: string,
  botTokens: string[],
  now = Date.now(),
): MiniAppLaunch | null {
  if (!initData || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash") ?? "";
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  params.delete("hash");
  const checkString = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const signed = botTokens.some((token) => {
    const secret = createHmac("sha256", "WebAppData").update(token).digest();
    const calc = createHmac("sha256", secret).update(checkString).digest();
    return timingSafeEqual(calc, Buffer.from(hash, "hex"));
  });
  if (!signed) return null;
  const authDate = Number(params.get("auth_date") ?? 0);
  if (!authDate || Math.abs(now / 1000 - authDate) > INIT_DATA_MAX_AGE_S)
    return null;
  let user: Record<string, unknown> | null = null;
  try {
    user = JSON.parse(params.get("user") ?? "null");
  } catch {
    return null;
  }
  if (user?.id == null) return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    profile: {
      id: String(user.id),
      first_name: str(user.first_name),
      last_name: str(user.last_name),
      username: str(user.username),
      photo_url: str(user.photo_url),
    },
    startParam: params.get("start_param"),
  };
}
