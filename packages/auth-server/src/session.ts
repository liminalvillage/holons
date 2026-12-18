// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The session cookie of a Holons server: an HS256 JWT for every sign-in
// method. Each app has its own realm (JWT issuer + audience) and cookie name;
// the apps share AUTH_JWT_SECRET, so the realm is what keeps a kiosk session
// from being accepted by the web and the other way round.
//
//   sub  telegram:<id> | email:<addr> | oidc:<iss|sub> | whatsapp:<lid> |
//        signal:<aci> | nostr:<hex>
//   jti / sv / auth_time   revocation + absolute lifetime (see
//                          @holons/core/auth session rules)
//
// Lifetimes come from the deployment AuthPolicy (community: 30-day sliding,
// no cap — unchanged; business: 30 days idle, re-authenticate every 90 days). Every
// read goes through the revocation store, so logout (jti denylist) and
// logout-everywhere (subject version bump) take effect on the next request.
// Tokens minted before revocation existed have no jti/sv and stay valid.

import { SignJWT, jwtVerify } from "jose";
import {
  checkSession,
  newSessionId,
  normalizeEmail,
  sessionAuthTime,
  sessionExpiry,
  type SessionClaims,
  type SessionPolicy,
  type SessionRevocationStore,
} from "@holons/core/auth";
import type { TelegramProfile } from "./telegram-oidc.js";

const enc = new TextEncoder();

/** What an email/OIDC session remembers about the person (display only). */
export interface CustodialProfile {
  name?: string;
  email?: string;
  picture?: string;
}

export type KeyProvider = "passkey" | "nostr" | "ethereum";
export type CustodialSessionProvider = "email" | "oidc" | "whatsapp" | "signal";

/** Who a session cookie belongs to. */
export type SessionIdentity =
  | { kind: "telegram"; profile: TelegramProfile }
  | {
      kind: "custodial";
      provider: CustodialSessionProvider;
      /** Custodial subject: normalized email, oidcSubject(iss, sub), or a chat account id. */
      subject: string;
      /** OIDC provider id (google, microsoft, …) — display/routing only. */
      providerId?: string;
      /**
       * Holons ID, OIDC sign-ins: the address that was proved to be this
       * person's when the session was minted (vouched for by the provider, or
       * confirmed by an emailed code). It may join or become a way in to
       * their account; `profile.email` never does — that is only what the
       * provider reports.
       */
      vouchedEmail?: string;
      profile: CustodialProfile;
    }
  | { kind: "key"; pubkey: string; provider: KeyProvider };

/** Which app a session belongs to: its JWT issuer and audience. */
export interface SessionRealm {
  issuer: string;
  audience: string;
}

export interface SessionContext extends SessionRealm {
  jwtSecret: string;
  policy: SessionPolicy;
  store: SessionRevocationStore;
  /** Unix seconds; injectable for tests. */
  now?: () => number;
}

export interface VerifiedSession {
  identity: SessionIdentity;
  claims: SessionClaims;
}

const nowS = (ctx: SessionContext) =>
  ctx.now ? ctx.now() : Math.floor(Date.now() / 1000);

// jose skips the issuer/audience check when the option is empty, so a
// context without a realm would accept every app's tokens. Refuse it.
function requireRealm(ctx: SessionContext): void {
  if (!ctx.issuer || !ctx.audience)
    throw new Error("session: the context needs an issuer and an audience");
}

/** The JWT `sub` for an identity — also the revocation subject. */
export function sessionSubject(identity: SessionIdentity): string {
  switch (identity.kind) {
    case "telegram":
      return `telegram:${identity.profile.id}`;
    case "custodial":
      return `${identity.provider}:${identity.subject}`;
    case "key":
      return `nostr:${identity.pubkey}`;
  }
}

function identityClaims(identity: SessionIdentity): Record<string, unknown> {
  switch (identity.kind) {
    case "telegram": {
      const p = identity.profile;
      return {
        id: p.id,
        first_name: p.first_name,
        last_name: p.last_name,
        username: p.username,
        photo_url: p.photo_url,
      };
    }
    case "custodial":
      return {
        provider: identity.provider,
        pid: identity.providerId,
        name: identity.profile.name,
        email: identity.profile.email,
        picture: identity.profile.picture,
        ve: normalizeEmail(identity.vouchedEmail) ?? undefined,
      };
    case "key":
      if (!/^[0-9a-f]{64}$/.test(identity.pubkey))
        throw new Error("mintSession: pubkey must be 64-char hex");
      return { provider: identity.provider };
  }
}

/**
 * Mint a session token. Pass the previous session's claims when renewing so
 * the absolute lifetime keeps counting from the original sign-in.
 */
export async function mintSession(
  identity: SessionIdentity,
  ctx: SessionContext,
  previous?: SessionClaims,
): Promise<{ token: string; expiresAt: number }> {
  if (!ctx.jwtSecret) throw new Error("AUTH_JWT_SECRET is not configured");
  requireRealm(ctx);
  const now = nowS(ctx);
  const sub = sessionSubject(identity);
  const authTime = previous ? sessionAuthTime(previous, now) : now;
  const expiresAt = sessionExpiry(ctx.policy, authTime, now);
  const sv = await ctx.store.subjectVersion(sub);
  const token = await new SignJWT({
    ...identityClaims(identity),
    sv,
    auth_time: authTime,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(ctx.issuer)
    .setAudience(ctx.audience)
    .setSubject(sub)
    .setJti(newSessionId())
    .setIssuedAt(now)
    .setExpirationTime(expiresAt)
    .sign(enc.encode(ctx.jwtSecret));
  return { token, expiresAt };
}

function parseIdentity(
  payload: Record<string, unknown>,
): SessionIdentity | null {
  const sub = String(payload.sub ?? "");
  if (sub.startsWith("nostr:")) {
    const pubkey = sub.slice("nostr:".length);
    if (!/^[0-9a-f]{64}$/.test(pubkey)) return null;
    const provider = payload.provider as string | undefined;
    return {
      kind: "key",
      pubkey,
      provider:
        provider === "passkey" || provider === "ethereum" ? provider : "nostr",
    };
  }
  for (const provider of ["email", "oidc", "whatsapp", "signal"] as const) {
    if (sub.startsWith(`${provider}:`)) {
      const subject = sub.slice(provider.length + 1);
      if (!subject) return null;
      return {
        kind: "custodial",
        provider,
        subject,
        providerId: (payload.pid as string | undefined) ?? undefined,
        ...(normalizeEmail(payload.ve)
          ? { vouchedEmail: normalizeEmail(payload.ve)! }
          : {}),
        profile: {
          name: payload.name as string | undefined,
          email: payload.email as string | undefined,
          picture: payload.picture as string | undefined,
        },
      };
    }
  }
  const id =
    typeof payload.id === "string" ? payload.id : sub.replace(/^telegram:/, "");
  if (!id) return null;
  return {
    kind: "telegram",
    profile: {
      id,
      first_name: payload.first_name as string | undefined,
      last_name: payload.last_name as string | undefined,
      username: payload.username as string | undefined,
      photo_url: payload.photo_url as string | undefined,
    },
  };
}

/** Verify signature, lifetime policy and revocation; null when not a live session. */
export async function readSession(
  token: string | undefined | null,
  ctx: SessionContext,
): Promise<VerifiedSession | null> {
  if (!token || !ctx.jwtSecret) return null;
  requireRealm(ctx);
  try {
    const { payload } = await jwtVerify(token, enc.encode(ctx.jwtSecret), {
      issuer: ctx.issuer,
      audience: ctx.audience,
      currentDate: new Date(nowS(ctx) * 1000),
    });
    const claims: SessionClaims = {
      sub: payload.sub,
      jti: payload.jti,
      iat: payload.iat,
      exp: payload.exp,
      auth_time:
        typeof payload.auth_time === "number" ? payload.auth_time : undefined,
      sv: typeof payload.sv === "number" ? payload.sv : undefined,
    };
    const verdict = await checkSession(claims, {
      store: ctx.store,
      policy: ctx.policy,
      now: nowS(ctx),
    });
    if (!verdict.ok) return null;
    const identity = parseIdentity(payload as Record<string, unknown>);
    return identity ? { identity, claims } : null;
  } catch {
    return null;
  }
}

/** Verify a session cookie and return whoever it belongs to, or null. */
export async function verifySessionIdentity(
  token: string | undefined | null,
  ctx: SessionContext,
): Promise<SessionIdentity | null> {
  return (await readSession(token, ctx))?.identity ?? null;
}

/** Logout: denylist this token until it would have expired anyway. */
export async function revokeSession(
  session: VerifiedSession,
  ctx: SessionContext,
): Promise<void> {
  if (session.claims.jti) {
    await ctx.store.revoke(
      session.claims.jti,
      session.claims.exp ?? nowS(ctx) + ctx.policy.idleTtlS,
    );
  }
}

/** Logout everywhere: every token this subject holds stops working. */
export async function revokeAllSessions(
  identity: SessionIdentity,
  ctx: SessionContext,
): Promise<void> {
  await ctx.store.bumpSubjectVersion(sessionSubject(identity));
}

/**
 * Cookie options; `expiresAt` (unix s) sets maxAge to the token's lifetime.
 * `domain` shares the cookie across subdomains (the kiosk's `.hubs.network`).
 */
export function sessionCookieOptions(
  secure: boolean,
  expiresAt: number,
  opts: { now?: number; domain?: string } = {},
) {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  return {
    path: "/",
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    maxAge: Math.max(0, expiresAt - now),
    ...(opts.domain ? { domain: opts.domain } : {}),
  };
}

/** Short-lived cookie options for transient PKCE/state during a redirect. */
export function transientCookieOptions(secure: boolean, domain?: string) {
  return {
    path: "/",
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    maxAge: 600, // 10 minutes to complete the round-trip
    ...(domain ? { domain } : {}),
  };
}
