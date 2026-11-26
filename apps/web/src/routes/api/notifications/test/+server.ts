// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/notifications/test { email } — send the signed-in user a fixed
// test message so they can confirm delivery works. Requires a session,
// content is not caller-controlled, and sends are rate-limited per user, so
// it cannot be used as a mail relay.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { authContext } from "$lib/server/auth/context";
import {
  SESSION_COOKIE,
  verifySessionIdentity,
} from "$lib/server/auth/session";
import { isValidEmail } from "@holons/core/notifications";
import { createTransports } from "$lib/server/notifications";
import { env } from "$env/dynamic/private";

const LIMIT = 3;
const WINDOW_MS = 60 * 60 * 1000;
const hits = new Map<string, number[]>();

export const POST: RequestHandler = async ({ cookies, request }) => {
  const identity = await verifySessionIdentity(
    cookies.get(SESSION_COOKIE),
    authContext().session,
  );
  if (!identity) return json({ error: "not signed in" }, { status: 401 });
  const who =
    identity.kind === "telegram"
      ? String(identity.profile.id)
      : identity.kind === "custodial"
        ? identity.subject
        : identity.pubkey;

  const body = (await request.json().catch(() => ({}))) as { email?: unknown };
  if (!isValidEmail(body.email)) {
    return json({ error: "invalid email" }, { status: 400 });
  }

  const now = Date.now();
  const recent = (hits.get(who) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) {
    return json(
      { error: "too many test messages, try later" },
      { status: 429 },
    );
  }
  hits.set(who, [...recent, now]);

  const email = createTransports(env).find((t) => t.channel === "email");
  try {
    await email!.send(body.email, {
      kind: "digest",
      subject: "Holons test notification",
      text: "Notifications are set up for this address.",
      html: "<p>Notifications are set up for this address.</p>",
    });
    return json({ ok: true });
  } catch (e) {
    console.error("[notify] test send failed", e);
    return json({ error: "delivery failed" }, { status: 502 });
  }
};
