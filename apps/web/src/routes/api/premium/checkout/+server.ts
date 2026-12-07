// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /api/premium/checkout { holon } → { url } — a Stripe Checkout page
// for the holon's AI premium (monthly). Anyone may pay for a holon: it is a
// gift to the group, and the grant names only the holon.

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
  cardCheckoutReady,
  createCardCheckout,
  isPremiumHolonId,
} from "$lib/server/premium";

export const POST: RequestHandler = async ({ request, url }) => {
  const body = (await request.json().catch(() => ({}))) as { holon?: unknown };
  const holon = typeof body.holon === "string" ? body.holon.trim() : "";
  if (!isPremiumHolonId(holon))
    return json({ error: "Which holon?" }, { status: 400 });
  if (!(await cardCheckoutReady()))
    return json(
      { error: "Card payments are not set up on this server." },
      { status: 503 },
    );
  try {
    return json({ url: await createCardCheckout(holon, url.origin) });
  } catch (err) {
    console.error("[premium] checkout failed:", (err as Error)?.message);
    return json(
      { error: "The card checkout could not be opened. Try again." },
      { status: 502 },
    );
  }
};
