// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/auth/key — mint a session for a key-based identity.
//
// The browser already holds a Nostr key: the one Holons ID handed over, a
// passkey's, or the person's own. It proves ownership with a NIP-98 event
// bound to this URL; we verify the signature + freshness and set the session
// cookie, with a `nostr:<pubkey>` subject. This is the only way a session
// starts here. Stateless: no challenge store, no user table. Refused when
// the deployment policy disables that method.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { isMethodAllowed, verifyAuthEvent } from "@holons/core/auth";
import {
  mintSession,
  sessionCookieOptions,
  SESSION_COOKIE,
  type KeyProvider,
} from "$lib/server/auth/session";
import { authContext } from "$lib/server/auth/context";
import { isNativeOrigin } from "@holons/auth-server";

const PROVIDERS: KeyProvider[] = ["passkey", "nostr"];

export const POST: RequestHandler = async ({ request, cookies, url }) => {
  const ctx = authContext();
  if (!ctx.jwtSecret) {
    return json(
      { error: "AUTH_JWT_SECRET is not configured" },
      { status: 500 },
    );
  }

  let body: { event?: unknown; provider?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON body" }, { status: 400 });
  }

  const provider = PROVIDERS.includes(body.provider as KeyProvider)
    ? (body.provider as KeyProvider)
    : "nostr";
  if (!isMethodAllowed(ctx.policy, provider)) {
    return json(
      { error: "Key sign-in is disabled on this server" },
      { status: 403 },
    );
  }

  const verdict = verifyAuthEvent(body.event, {
    url: `${url.origin}/api/auth/key`,
    method: "POST",
  });
  if (!verdict.ok) {
    return json(
      { error: `Invalid auth proof (${verdict.reason})` },
      { status: 401 },
    );
  }

  const { token, expiresAt } = await mintSession(
    { kind: "key", pubkey: verdict.pubkey, provider },
    ctx.session,
  );
  cookies.set(
    SESSION_COOKIE,
    token,
    sessionCookieOptions(url.protocol === "https:", expiresAt),
  );
  // A native app proves the key the same way but holds the session as a
  // bearer token (its webview drops the cross-site cookie).
  const native = isNativeOrigin(request.headers.get("origin"))
    ? { session: { token, expiresAt } }
    : {};
  return json({ ok: true, pubkey: verdict.pubkey, provider, ...native });
};
